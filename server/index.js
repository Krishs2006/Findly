import dns from "node:dns";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MongoClient, ObjectId } from "mongodb";
import { v2 as cloudinary } from "cloudinary";
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { GoogleGenAI } from "@google/genai";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, ".env") });

// Cloudinary Configuration
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

dns.setServers(["8.8.8.8", "8.8.4.4"]);
let mongoClient = null;

const DB_NAME = "findly";
const COLLECTION_NAME = "foundItems";
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_MATCH_IMAGES = 20;
const RECOVERY_STATUSES = [
  "With Finder",
  "Submitted to Staff Room",
  "Submitted to Security Office",
  "Submitted to Reception",
  "Other Location",
];
const DEFAULT_RECOVERY_STATUS = "With Finder";

let foundItemsCollection = null;

const app = express();

app.use(cors());
app.use(express.json({ limit: "12mb" }));

// Handle oversized JSON payloads cleanly
app.use((err, req, res, next) => {
  if (err?.type === "entity.too.large") {
    return res.status(413).json({
      success: false,
      error: "Image payload is too large. Please upload an image smaller than 5MB.",
    });
  }
  if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
    return res.status(400).json({
      success: false,
      error: "Invalid JSON request body.",
    });
  }
  next(err);
});

// Gemini API connection
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
});

function normalizeMimeType(mimeType) {
  if (typeof mimeType !== "string") return "";
  const cleaned = mimeType.split(";")[0].trim().toLowerCase();
  return cleaned === "image/jpg" ? "image/jpeg" : cleaned;
}

function parseAndValidateImage(imageData, mimeType) {
  if (typeof imageData !== "string" || !imageData.trim()) {
    const err = new Error("Image data is required.");
    err.statusCode = 400;
    throw err;
  }

  let resolvedMime = normalizeMimeType(mimeType);
  let base64Payload = imageData.trim();

  const dataUrlMatch = base64Payload.match(/^data:([^;]+);base64,(.+)$/i);
  if (dataUrlMatch) {
    resolvedMime = normalizeMimeType(dataUrlMatch[1]) || resolvedMime;
    base64Payload = dataUrlMatch[2].trim();
  }

  if (!ALLOWED_MIME_TYPES.has(resolvedMime)) {
    const err = new Error("Only JPG, JPEG, PNG and WEBP images are supported.");
    err.statusCode = 400;
    throw err;
  }

  const byteLength = Buffer.byteLength(base64Payload, "base64");
  if (byteLength === 0) {
    const err = new Error("Uploaded image file is empty or invalid.");
    err.statusCode = 400;
    throw err;
  }

  if (byteLength > MAX_IMAGE_BYTES) {
    const err = new Error("Image must be smaller than 5MB.");
    err.statusCode = 400;
    throw err;
  }

  return {
    mimeType: resolvedMime,
    base64Data: base64Payload,
    dataUri: `data:${resolvedMime};base64,${base64Payload}`,
  };
}

function resolveRecoveryStatus(doc) {
  if (typeof doc?.recoveryStatus === "string" && RECOVERY_STATUSES.includes(doc.recoveryStatus)) {
    return doc.recoveryStatus;
  }
  if (typeof doc?.status === "string" && RECOVERY_STATUSES.includes(doc.status)) {
    return doc.status;
  }
  return DEFAULT_RECOVERY_STATUS;
}

function formatFoundItem(doc) {
  return {
    id: doc._id.toString(),
    name: doc.name || "",
    category: doc.category || "",
    description: doc.description || "",
    location: doc.location || "",
    date: doc.date || "",
    status: doc.status || "Found",
    recoveryStatus: resolveRecoveryStatus(doc),
    recoveryLocation: typeof doc.recoveryLocation === "string" ? doc.recoveryLocation : "",
    finderName: typeof doc.finderName === "string" ? doc.finderName : "",
    imageUrl: doc.imageUrl || "",
    cloudinaryPublicId: doc.cloudinaryPublicId || "",
    createdAt: doc.createdAt || null,
    lastUpdated: doc.lastUpdated || doc.createdAt || null,
  };
}

async function fetchImageAsInlinePart(imageUrl) {
  if (!imageUrl || typeof imageUrl !== "string") return null;

  try {
    const response = await fetch(imageUrl, {
      signal: AbortSignal.timeout(8000),
    });

    if (!response.ok) {
      console.warn(`Failed to fetch found item image (${response.status}): ${imageUrl}`);
      return null;
    }

    const contentType = normalizeMimeType(response.headers.get("content-type") || "");
    if (!ALLOWED_MIME_TYPES.has(contentType)) {
      console.warn(`Unsupported remote image type "${contentType}" for: ${imageUrl}`);
      return null;
    }

    const arrayBuffer = await response.arrayBuffer();
    if (arrayBuffer.byteLength === 0 || arrayBuffer.byteLength > 7 * 1024 * 1024) {
      console.warn(`Skipping found item image due to size (${arrayBuffer.byteLength} bytes): ${imageUrl}`);
      return null;
    }

    return {
      mimeType: contentType,
      data: Buffer.from(arrayBuffer).toString("base64"),
    };
  } catch (error) {
    console.warn(`Error downloading image for AI comparison (${imageUrl}):`, error.message);
    return null;
  }
}

function parseGeminiJsonResponse(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) {
    throw new Error("Empty response from AI model.");
  }

  const cleaned = rawText
    .replace(/```json/gi, "")
    .replace(/```/g, "")
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    }
    throw new Error("AI response was not valid JSON.");
  }
}

function requireDatabase(req, res, next) {
  if (!foundItemsCollection) {
    return res.status(503).json({
      success: false,
      error: "Database connection is not ready yet. Please try again shortly.",
    });
  }
  next();
}

// Home route
app.get("/", (req, res) => {
  res.send("Findly Backend is Running!");
});

// Get all found items from MongoDB
app.get("/api/items", requireDatabase, async (req, res) => {
  try {
    const docs = await foundItemsCollection
      .find({})
      .sort({ createdAt: -1, _id: -1 })
      .toArray();

    res.json({
      success: true,
      items: docs.map(formatFoundItem),
    });
  } catch (error) {
    console.error("Fetch Items Error:", error);
    res.status(500).json({
      success: false,
      error: "Failed to load found items from the database.",
    });
  }
});

// Create a new found item (upload photo to Cloudinary + save metadata in MongoDB)
app.post("/api/items", requireDatabase, async (req, res) => {
  let uploadedPublicId = null;

  try {
    const {
      name,
      category,
      description,
      location,
      date,
      status,
      recoveryStatus,
      recoveryLocation,
      finderName,
      finderContact,
      imageData,
      mimeType,
    } = req.body || {};

    const trimmedName = typeof name === "string" ? name.trim() : "";
    const trimmedCategory = typeof category === "string" ? category.trim() : "";
    const trimmedDescription = typeof description === "string" ? description.trim() : "";
    const trimmedLocation = typeof location === "string" ? location.trim() : "";
    const trimmedDate = typeof date === "string" ? date.trim() : "";
    const trimmedStatus = typeof status === "string" && status.trim() ? status.trim() : "Found";
    const rawRecoveryStatus =
      typeof recoveryStatus === "string" && recoveryStatus.trim()
        ? recoveryStatus.trim()
        : DEFAULT_RECOVERY_STATUS;
    const trimmedRecoveryLocation =
      typeof recoveryLocation === "string" ? recoveryLocation.trim() : "";
    const trimmedFinderName = typeof finderName === "string" ? finderName.trim() : "";
    const trimmedFinderContact = typeof finderContact === "string" ? finderContact.trim() : "";

    if (
      !trimmedName ||
      !trimmedCategory ||
      !trimmedDescription ||
      !trimmedLocation ||
      !trimmedDate ||
      !trimmedFinderName
    ) {
      return res.status(400).json({
        success: false,
        error:
          "Please fill in item name, category, description, found location, date, and finder name.",
      });
    }

    if (trimmedFinderName.length > 100) {
      return res.status(400).json({
        success: false,
        error: "Finder name must be 100 characters or fewer.",
      });
    }

    if (trimmedFinderContact.length > 40) {
      return res.status(400).json({
        success: false,
        error: "Finder contact number must be 40 characters or fewer.",
      });
    }

    if (!RECOVERY_STATUSES.includes(rawRecoveryStatus)) {
      return res.status(400).json({
        success: false,
        error: "Please select a valid recovery status.",
      });
    }

    if (trimmedRecoveryLocation.length > 150) {
      return res.status(400).json({
        success: false,
        error: "Recovery location / room number must be 150 characters or fewer.",
      });
    }

    if (!imageData) {
      return res.status(400).json({
        success: false,
        error: "Please upload a photo of the found item (JPG, JPEG, PNG, or WEBP).",
      });
    }

    const validatedImage = parseAndValidateImage(imageData, mimeType);

    const uploadResult = await cloudinary.uploader.upload(validatedImage.dataUri, {
      folder: "findly/found-items",
      resource_type: "image",
    });

    if (!uploadResult?.secure_url || !uploadResult?.public_id) {
      throw new Error("Cloudinary did not return an image URL.");
    }

    uploadedPublicId = uploadResult.public_id;
    const now = new Date();

    const newRecord = {
      name: trimmedName,
      category: trimmedCategory,
      description: trimmedDescription,
      location: trimmedLocation,
      date: trimmedDate,
      status: trimmedStatus,
      recoveryStatus: rawRecoveryStatus,
      recoveryLocation: trimmedRecoveryLocation,
      finderName: trimmedFinderName,
      finderContact: trimmedFinderContact,
      imageUrl: uploadResult.secure_url,
      cloudinaryPublicId: uploadResult.public_id,
      createdAt: now,
      lastUpdated: now,
    };

    const insertResult = await foundItemsCollection.insertOne(newRecord);
    const savedItem = formatFoundItem({
      _id: insertResult.insertedId,
      ...newRecord,
    });

    res.status(201).json({
      success: true,
      item: savedItem,
      message: "Found item reported and saved successfully.",
    });
  } catch (error) {
    if (uploadedPublicId) {
      try {
        await cloudinary.uploader.destroy(uploadedPublicId);
      } catch (cleanupError) {
        console.error("Cloudinary cleanup error:", cleanupError.message);
      }
    }

    console.error("Create Item Error:", error);
    const statusCode = error.statusCode || 500;
    res.status(statusCode).json({
      success: false,
      error:
        statusCode === 400
          ? error.message
          : "Failed to save found item. Please check your configuration and try again.",
    });
  }
});

// Update an item's recovery status and optional location/room number
app.patch("/api/items/:id/status", requireDatabase, async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        error: "Invalid item ID.",
      });
    }

    const { recoveryStatus, recoveryLocation } = req.body || {};
    const nextStatus = typeof recoveryStatus === "string" ? recoveryStatus.trim() : "";
    const nextLocation = typeof recoveryLocation === "string" ? recoveryLocation.trim() : "";

    if (!RECOVERY_STATUSES.includes(nextStatus)) {
      return res.status(400).json({
        success: false,
        error: "Please select a valid recovery status.",
      });
    }

    if (nextLocation.length > 150) {
      return res.status(400).json({
        success: false,
        error: "Location / room number must be 150 characters or fewer.",
      });
    }

    const objectId = new ObjectId(id);
    const existingDoc = await foundItemsCollection.findOne({ _id: objectId });

    if (!existingDoc) {
      return res.status(404).json({
        success: false,
        error: "Found item not found.",
      });
    }

    const currentStatus = resolveRecoveryStatus(existingDoc);
    const currentLocation =
      typeof existingDoc.recoveryLocation === "string" ? existingDoc.recoveryLocation : "";
    const hasChanged = currentStatus !== nextStatus || currentLocation !== nextLocation;
    const updatedTimestamp =
      hasChanged || !existingDoc.lastUpdated ? new Date() : existingDoc.lastUpdated;

    await foundItemsCollection.updateOne(
      { _id: objectId },
      {
        $set: {
          recoveryStatus: nextStatus,
          recoveryLocation: nextLocation,
          lastUpdated: updatedTimestamp,
        },
      }
    );

    const updatedItem = formatFoundItem({
      ...existingDoc,
      recoveryStatus: nextStatus,
      recoveryLocation: nextLocation,
      lastUpdated: updatedTimestamp,
    });

    res.json({
      success: true,
      item: updatedItem,
      message: hasChanged
        ? "Recovery status updated successfully."
        : "No changes detected; recovery status is up to date.",
    });
  } catch (error) {
    console.error("Update Status Error:", error);
    res.status(500).json({
      success: false,
      error: "Failed to update recovery status. Please try again.",
    });
  }
});

// Gemini AI visual + semantic matching
app.post("/api/match", requireDatabase, async (req, res) => {
  try {
    const { description, imageData, mimeType } = req.body || {};
    const trimmedDescription = typeof description === "string" ? description.trim() : "";

    if (!trimmedDescription && !imageData) {
      return res.status(400).json({
        success: false,
        error: "Please enter a description or upload an image.",
      });
    }

    let lostImage = null;
    if (imageData) {
      lostImage = parseAndValidateImage(imageData, mimeType);
    }

    const docs = await foundItemsCollection
      .find({})
      .sort({ createdAt: -1, _id: -1 })
      .toArray();

    const foundItems = docs.map(formatFoundItem);

    if (foundItems.length === 0) {
      return res.json({
        success: true,
        matches: [],
        message: "No found items have been reported yet.",
      });
    }

    // Fetch stored Cloudinary images server-side for visual comparison
    const itemsForVision = foundItems.slice(0, MAX_MATCH_IMAGES);
    const downloadedImages = await Promise.all(
      itemsForVision.map(async (item) => ({
        itemId: item.id,
        itemName: item.name,
        inlinePart: await fetchImageAsInlinePart(item.imageUrl),
      }))
    );

    const imageByItemId = new Map();
    for (const entry of downloadedImages) {
      if (entry.inlinePart) {
        imageByItemId.set(entry.itemId, entry.inlinePart);
      }
    }

    const itemCatalogForPrompt = foundItems.map((item) => ({
      id: item.id,
      name: item.name,
      category: item.category,
      description: item.description,
      location: item.location,
      date: item.date,
      status: item.status,
      recoveryStatus: item.recoveryStatus,
      recoveryLocation: item.recoveryLocation,
      hasPhotoAttached: imageByItemId.has(item.id),
    }));

    const prompt = `
You are an intelligent Campus Lost and Found AI assistant.

LOST ITEM DESCRIPTION:
${trimmedDescription || "No written description provided. Analyze the uploaded lost-item image."}

FOUND ITEMS DATABASE (actual records from MongoDB):
${JSON.stringify(itemCatalogForPrompt, null, 2)}

Instructions:
1. Compare the lost item's description and (if provided) uploaded photo against both the descriptions and attached photos of the found items.
2. Identify visual and semantic characteristics: item type, color, shape, material, brand/markings, and context.
3. Return ONLY valid JSON in this exact format:
{
  "matches": [
    {
      "id": "<exact id string from FOUND ITEMS DATABASE>",
      "score": 85,
      "reason": "Short explanation of why this item may match (visual and/or description similarities)."
    }
  ],
  "message": "Short helpful summary message."
}

Strict Rules:
1. Only return exact "id" values present in FOUND ITEMS DATABASE. Never invent IDs or items.
2. Only include reasonably relevant matches (score >= 25).
3. Sort matches from highest score to lowest score.
4. Similarity scores are estimated matches, NOT proof of ownership.
5. If no relevant match exists, return an empty "matches" array: [].
`;

    const contents = [{ text: prompt }];

    if (lostImage) {
      contents.push({ text: "LOST ITEM PHOTO (uploaded by user):" });
      contents.push({
        inlineData: {
          mimeType: lostImage.mimeType,
          data: lostImage.base64Data,
        },
      });
    }

    for (const item of itemsForVision) {
      const foundImage = imageByItemId.get(item.id);
      if (foundImage) {
        contents.push({
          text: `FOUND ITEM PHOTO for id "${item.id}" (${item.name}):`,
        });
        contents.push({
          inlineData: foundImage,
        });
      }
    }

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash-lite",
      contents,
    });

    const aiResult = parseGeminiJsonResponse(response.text);
    const itemsById = new Map(foundItems.map((item) => [item.id, item]));
    const seenIds = new Set();

    const matches = (Array.isArray(aiResult.matches) ? aiResult.matches : [])
      .filter((match) => {
        const matchId = match?.id != null ? String(match.id) : "";
        if (!matchId || !itemsById.has(matchId) || seenIds.has(matchId)) {
          return false;
        }
        seenIds.add(matchId);
        return true;
      })
      .map((match) => {
        const item = itemsById.get(String(match.id));
        const numericScore = Math.round(Math.min(100, Math.max(0, Number(match.score) || 0)));

        return {
          ...item,
          score: numericScore,
          reason:
            typeof match.reason === "string" && match.reason.trim()
              ? match.reason.trim()
              : "Possible visual or description match (estimated).",
        };
      })
      .filter((match) => match.score > 0)
      .sort((a, b) => b.score - a.score);

    res.json({
      success: true,
      matches,
      message:
        typeof aiResult.message === "string" && aiResult.message.trim()
          ? aiResult.message.trim()
          : matches.length > 0
            ? "Estimated AI matches found."
            : "No relevant matches found.",
    });
  } catch (error) {
    console.error("AI Matching Error:", error);
    const statusCode = error.statusCode || 500;
    res.status(statusCode).json({
      success: false,
      error:
        statusCode === 400
          ? error.message
          : "AI matching failed. Please try again in a moment.",
    });
  }
});

// Start server
async function startServer() {
  try {
    if (!process.env.MONGODB_URI) {
      throw new Error("MONGODB_URI is missing in server/.env");
    }

    mongoClient = new MongoClient(process.env.MONGODB_URI);
    await mongoClient.connect();
    const db = mongoClient.db(DB_NAME);
    await db.command({ ping: 1 });
    foundItemsCollection = db.collection(COLLECTION_NAME);

    console.log(`MongoDB Atlas Connected Successfully! Using ${DB_NAME}.${COLLECTION_NAME}`);

    const PORT = process.env.PORT || 5000;
    app.listen(PORT, () => {
      console.log(`Findly Backend running on port ${PORT}`);
    });
  } catch (error) {
    console.error("MongoDB Connection Failed:", error.message);
    process.exit(1);
  }
}

startServer();
