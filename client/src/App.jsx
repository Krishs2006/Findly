import { useCallback, useEffect, useState } from "react";
import "./App.css";

const API_BASE_URL = import.meta.env.VITE_API_URL || "http://localhost:5000";
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);
const CATEGORIES = [
  "Bag",
  "Bottle",
  "Electronics",
  "ID Card",
  "Personal",
  "Keys",
  "Books",
  "Accessories",
  "Other",
];
const RECOVERY_STATUSES = [
  "With Finder",
  "Submitted to Staff Room",
  "Submitted to Security Office",
  "Submitted to Reception",
  "Other Location",
];
const DEFAULT_RECOVERY_STATUS = "With Finder";

function getTodayDateString() {
  return new Date().toISOString().split("T")[0];
}

function formatTimestamp(value) {
  if (!value) return "Not recorded";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "Not recorded";
  return parsed.toLocaleString([], {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function readImageFile(file) {
  return new Promise((resolve, reject) => {
    if (!file) {
      reject(new Error("No file selected."));
      return;
    }

    const mimeType = (file.type || "").toLowerCase();
    if (!ALLOWED_IMAGE_TYPES.has(mimeType)) {
      reject(new Error("Only JPG, JPEG, PNG, and WEBP images are supported."));
      return;
    }

    if (file.size > MAX_IMAGE_BYTES) {
      reject(new Error("Image must be smaller than 5MB."));
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const base64 = result.split(",")[1] || "";
      if (!base64) {
        reject(new Error("Could not read the selected image file."));
        return;
      }

      resolve({
        data: base64,
        mimeType: mimeType === "image/jpg" ? "image/jpeg" : mimeType,
        preview: result,
      });
    };
    reader.onerror = () => reject(new Error("Failed to read image file."));
    reader.readAsDataURL(file);
  });
}

function App() {
  const [items, setItems] = useState([]);
  const [itemsLoading, setItemsLoading] = useState(true);
  const [itemsError, setItemsError] = useState("");

  const [description, setDescription] = useState("");
  const [matches, setMatches] = useState([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchMessage, setSearchMessage] = useState("");
  const [searchError, setSearchError] = useState("");
  const [hasSearched, setHasSearched] = useState(false);

  const [activeNav, setActiveNav] = useState("overview");
  const [activeTab, setActiveTab] = useState("All Items");
  const [selectedItem, setSelectedItem] = useState(null);

  const [lostImage, setLostImage] = useState(null);
  const [lostPreview, setLostPreview] = useState("");

  // Report Found Item form state
  const [foundName, setFoundName] = useState("");
  const [foundCategory, setFoundCategory] = useState("Bag");
  const [foundDescription, setFoundDescription] = useState("");
  const [foundLocation, setFoundLocation] = useState("");
  const [foundDate, setFoundDate] = useState(getTodayDateString);
  const [foundRecoveryStatus, setFoundRecoveryStatus] = useState(DEFAULT_RECOVERY_STATUS);
  const [foundRecoveryLocation, setFoundRecoveryLocation] = useState("");
  const [finderName, setFinderName] = useState("");
  const [finderContact, setFinderContact] = useState("");
  const [foundImage, setFoundImage] = useState(null);
  const [foundPreview, setFoundPreview] = useState("");
  const [reportLoading, setReportLoading] = useState(false);
  const [reportSuccess, setReportSuccess] = useState("");
  const [reportError, setReportError] = useState("");

  // Modal recovery status edit state
  const [editRecoveryStatus, setEditRecoveryStatus] = useState(DEFAULT_RECOVERY_STATUS);
  const [editRecoveryLocation, setEditRecoveryLocation] = useState("");
  const [updateLoading, setUpdateLoading] = useState(false);
  const [updateSuccess, setUpdateSuccess] = useState("");
  const [updateError, setUpdateError] = useState("");

  const fetchItems = useCallback(async () => {
    setItemsLoading(true);
    setItemsError("");

    try {
      const response = await fetch(`${API_BASE_URL}/api/items`);
      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(data.error || "Failed to load found items.");
      }

      setItems(Array.isArray(data.items) ? data.items : []);
    } catch (error) {
      setItemsError(error.message || "Unable to connect to the server.");
    } finally {
      setItemsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchItems();
  }, [fetchItems]);

  const scrollToSection = (navKey, sectionId) => {
    setActiveNav(navKey);
    if (sectionId) {
      document.getElementById(sectionId)?.scrollIntoView({ behavior: "smooth" });
    } else {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  const handleLostImageChange = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setSearchError("");
    try {
      const parsed = await readImageFile(file);
      setLostImage({ data: parsed.data, mimeType: parsed.mimeType });
      setLostPreview(parsed.preview);
    } catch (error) {
      setSearchError(error.message);
      event.target.value = "";
    }
  };

  const clearLostImage = () => {
    setLostImage(null);
    setLostPreview("");
    const input = document.getElementById("itemImage");
    if (input) input.value = "";
  };

  const searchItem = async () => {
    if (!description.trim() && !lostImage) return;

    setSearchLoading(true);
    setMatches([]);
    setSearchMessage("");
    setSearchError("");
    setHasSearched(true);

    try {
      const response = await fetch(`${API_BASE_URL}/api/match`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          description,
          imageData: lostImage?.data || null,
          mimeType: lostImage?.mimeType || null,
        }),
      });

      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(data.error || "AI matching failed.");
      }

      setMatches(Array.isArray(data.matches) ? data.matches : []);
      setSearchMessage(data.message || "Search completed.");
    } catch (error) {
      setSearchError(error.message || "AI matching failed. Please try again.");
    } finally {
      setSearchLoading(false);
    }
  };

  const handleFoundImageChange = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setReportError("");
    setReportSuccess("");
    try {
      const parsed = await readImageFile(file);
      setFoundImage({ data: parsed.data, mimeType: parsed.mimeType });
      setFoundPreview(parsed.preview);
    } catch (error) {
      setReportError(error.message);
      event.target.value = "";
    }
  };

  const clearFoundImage = () => {
    setFoundImage(null);
    setFoundPreview("");
    const input = document.getElementById("foundItemImage");
    if (input) input.value = "";
  };

  const openItemModal = (item) => {
    setSelectedItem(item);
    setEditRecoveryStatus(
      RECOVERY_STATUSES.includes(item.recoveryStatus)
        ? item.recoveryStatus
        : DEFAULT_RECOVERY_STATUS
    );
    setEditRecoveryLocation(item.recoveryLocation || "");
    setUpdateError("");
    setUpdateSuccess("");
  };

  const closeItemModal = () => {
    setSelectedItem(null);
    setUpdateError("");
    setUpdateSuccess("");
  };

  const handleStatusUpdate = async (event) => {
    event.preventDefault();
    if (!selectedItem?.id) return;

    setUpdateLoading(true);
    setUpdateError("");
    setUpdateSuccess("");

    try {
      const response = await fetch(`${API_BASE_URL}/api/items/${selectedItem.id}/status`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          recoveryStatus: editRecoveryStatus,
          recoveryLocation: editRecoveryLocation.trim(),
        }),
      });

      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(data.error || "Failed to update recovery status.");
      }

      const updatedItem = data.item;
      setSelectedItem((prev) => (prev ? { ...prev, ...updatedItem } : updatedItem));
      setEditRecoveryStatus(updatedItem.recoveryStatus || DEFAULT_RECOVERY_STATUS);
      setEditRecoveryLocation(updatedItem.recoveryLocation || "");
      setItems((prev) =>
        prev.map((entry) => (entry.id === updatedItem.id ? { ...entry, ...updatedItem } : entry))
      );
      setMatches((prev) =>
        prev.map((entry) => (entry.id === updatedItem.id ? { ...entry, ...updatedItem } : entry))
      );
      setUpdateSuccess(data.message || "Recovery status updated.");
    } catch (error) {
      setUpdateError(error.message || "Unable to update recovery status.");
    } finally {
      setUpdateLoading(false);
    }
  };

  const handleReportSubmit = async (event) => {
    event.preventDefault();
    setReportError("");
    setReportSuccess("");

    if (
      !foundName.trim() ||
      !foundCategory.trim() ||
      !foundDescription.trim() ||
      !foundLocation.trim() ||
      !foundDate ||
      !finderName.trim()
    ) {
      setReportError("Please fill in all required item and finder details.");
      return;
    }

    if (!foundImage) {
      setReportError("Please upload a photo of the found item.");
      return;
    }

    setReportLoading(true);

    try {
      const response = await fetch(`${API_BASE_URL}/api/items`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: foundName.trim(),
          category: foundCategory.trim(),
          description: foundDescription.trim(),
          location: foundLocation.trim(),
          date: foundDate,
          recoveryStatus: foundRecoveryStatus,
          recoveryLocation: foundRecoveryLocation.trim(),
          finderName: finderName.trim(),
          finderContact: finderContact.trim(),
          imageData: foundImage.data,
          mimeType: foundImage.mimeType,
        }),
      });

      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(data.error || "Failed to report found item.");
      }

      setFoundName("");
      setFoundCategory("Bag");
      setFoundDescription("");
      setFoundLocation("");
      setFoundDate(getTodayDateString());
      setFoundRecoveryStatus(DEFAULT_RECOVERY_STATUS);
      setFoundRecoveryLocation("");
      setFinderName("");
      setFinderContact("");
      clearFoundImage();
      setActiveTab("All Items");
      setReportSuccess(data.message || "Found item reported and saved successfully.");

      await fetchItems();
    } catch (error) {
      setReportError(error.message || "Failed to submit found item.");
    } finally {
      setReportLoading(false);
    }
  };

  const availableCategories = ["All Items", ...new Set(items.map((item) => item.category).filter(Boolean))];
  const filteredItems =
    activeTab === "All Items"
      ? items
      : items.filter((item) => item.category === activeTab);

  return (
    <div className="app-layout">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon">F</div>
          <div>
            <h2>Findly</h2>
            <span>CAMPUS CONNECT</span>
          </div>
        </div>

        <p className="nav-label">WORKSPACE</p>

        <button
          className={activeNav === "overview" ? "nav-item active" : "nav-item"}
          onClick={() => scrollToSection("overview", null)}
        >
          ⌂ Overview
        </button>
        <button
          className={activeNav === "search" ? "nav-item active" : "nav-item"}
          onClick={() => scrollToSection("search", "search-section")}
        >
          ⌕ AI Search
        </button>
        <button
          className={activeNav === "report" ? "nav-item active" : "nav-item"}
          onClick={() => scrollToSection("report", "report-section")}
        >
          ＋ Report Found
        </button>
        <button
          className={activeNav === "items" ? "nav-item active" : "nav-item"}
          onClick={() => scrollToSection("items", "items-section")}
        >
          ▦ Found Items
        </button>

        <div className="sidebar-bottom">
          <div className="help-card">
            <div>✦</div>
            <h3>Powered by Gemini AI</h3>
            <p>Smart visual and semantic matching for lost &amp; found items.</p>
          </div>
          <p className="campus-label">YOUR CAMPUS · BHOPAL</p>
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div>
            <span className="breadcrumb">Workspace / Overview</span>
            <h2>Campus Lost &amp; Found</h2>
          </div>
          <div className="status-pill">
            <span></span> AI SYSTEM ONLINE
          </div>
        </header>

        <section className="welcome">
          <div>
            <span className="eyebrow">YOUR CAMPUS, CONNECTED</span>
            <h1>
              Lost something?
              <br />
              <span>Let&apos;s find it.</span>
            </h1>
            <p>
              Describe what you lost or upload a photo. Our AI compares descriptions and images
              <br className="desktop-break" /> to suggest the closest possible matches.
            </p>
            <div className="hero-actions">
              <button
                className="primary-button"
                onClick={() => scrollToSection("search", "search-section")}
              >
                Find my item <span>→</span>
              </button>
              <button
                className="secondary-button"
                onClick={() => scrollToSection("report", "report-section")}
              >
                Report found item
              </button>
            </div>
          </div>
          <div className="welcome-art">
            <div className="art-circle">⌕</div>
            <div className="art-tag">✦ AI MATCHING</div>
            <div className="art-small">FOUND IT. RETURN IT.</div>
          </div>
        </section>

        <section className="stats">
          <div className="stat-card">
            <span>▦</span>
            <p>FOUND ITEMS</p>
            <h2>{itemsLoading ? "..." : items.length}</h2>
          </div>
          <div className="stat-card">
            <span>✦</span>
            <p>AI POWERED</p>
            <h2>Vision Match</h2>
          </div>
          <div className="stat-card">
            <span>⌖</span>
            <p>LOCATION</p>
            <h2>Campus</h2>
          </div>
        </section>

        <section className="search-section" id="search-section">
          <div className="section-heading">
            <div>
              <span className="eyebrow">INTELLIGENT SEARCH</span>
              <h2>What did you lose?</h2>
              <p>Describe your item and optionally attach a photo for AI visual matching.</p>
            </div>
            <span className="gemini-badge">✦ GEMINI AI</span>
          </div>

          <div className="search-box">
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Example: I lost my dark laptop bag somewhere near the library yesterday..."
            />
            <div className="upload-area">
              <label htmlFor="itemImage" className="upload-button">
                📷 Upload Item Photo (Optional)
              </label>

              <input
                id="itemImage"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                hidden
                onChange={handleLostImageChange}
              />

              {lostPreview && (
                <div className="image-preview">
                  <img src={lostPreview} alt="Uploaded lost item preview" />
                  <button type="button" onClick={clearLostImage}>
                    Remove ✕
                  </button>
                </div>
              )}
            </div>

            {searchError && <div className="feedback-banner error-banner">{searchError}</div>}

            <div className="search-footer">
              <span>✦ Visual &amp; natural language search enabled</span>
              <button
                onClick={searchItem}
                disabled={searchLoading || (!description.trim() && !lostImage)}
              >
                {searchLoading ? "Searching..." : "Find matches →"}
              </button>
            </div>
          </div>

          {searchLoading && (
            <div className="loading-message">
              ✦ Gemini is comparing your description and photos against found items...
            </div>
          )}

          {hasSearched && !searchLoading && !searchError && (
            <div className="results-section">
              <div className="results-header">
                <div>
                  <h3>AI Search Results</h3>
                  <p>{searchMessage}</p>
                </div>
                <span className="estimate-disclaimer">
                  Similarity scores are AI-estimated matches, not proof of ownership.
                </span>
              </div>

              {matches.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-icon">⌕</div>
                  <h4>No relevant matches found</h4>
                  <p>
                    Try adding more specific details (color, brand, markings, or location) or
                    upload a clearer photo.
                  </p>
                </div>
              ) : (
                <div className="item-grid">
                  {matches.map((item) => (
                    <div className="item-card match-card" key={item.id}>
                      <div className="item-top">
                        <span className="match-score">~{item.score}% estimated match</span>
                        <span className="item-category">{item.category}</span>
                      </div>
                      <div className="item-illustration">
                        {item.imageUrl ? (
                          <img src={item.imageUrl} alt={item.name} className="item-photo" />
                        ) : (
                          <span>✧</span>
                        )}
                      </div>
                      <h3>{item.name}</h3>
                      <p>{item.description}</p>
                      <div className="item-location">⌖ Found at {item.location}</div>
                      <div className="recovery-badge">
                        <span className="recovery-dot">●</span>{" "}
                        <span>{item.recoveryStatus || DEFAULT_RECOVERY_STATUS}</span>
                        {item.recoveryLocation && (
                          <span className="recovery-room"> · {item.recoveryLocation}</span>
                        )}
                      </div>
                      <div className="match-reason">{item.reason}</div>
                      <button onClick={() => openItemModal(item)}>View details →</button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>

        <section className="report-section" id="report-section">
          <div className="section-heading">
            <div>
              <span className="eyebrow">CONTRIBUTE TO CAMPUS</span>
              <h2>Report a found item</h2>
              <p>Found something on campus? Upload its photo and details so the owner can find it.</p>
            </div>
          </div>

          <form className="report-card" onSubmit={handleReportSubmit}>
            <div className="form-grid">
              <div className="form-field">
                <label htmlFor="found-name">Item Name *</label>
                <input
                  id="found-name"
                  type="text"
                  value={foundName}
                  onChange={(e) => setFoundName(e.target.value)}
                  placeholder="e.g. Black Laptop Backpack"
                  required
                />
              </div>

              <div className="form-field">
                <label htmlFor="found-category">Category *</label>
                <select
                  id="found-category"
                  value={foundCategory}
                  onChange={(e) => setFoundCategory(e.target.value)}
                  required
                >
                  {CATEGORIES.map((category) => (
                    <option key={category} value={category}>
                      {category}
                    </option>
                  ))}
                </select>
              </div>

              <div className="form-field">
                <label htmlFor="found-location">Found Location *</label>
                <input
                  id="found-location"
                  type="text"
                  value={foundLocation}
                  onChange={(e) => setFoundLocation(e.target.value)}
                  placeholder="e.g. Main Library, 2nd Floor"
                  required
                />
              </div>

              <div className="form-field">
                <label htmlFor="found-date">Date Found *</label>
                <input
                  id="found-date"
                  type="date"
                  value={foundDate}
                  onChange={(e) => setFoundDate(e.target.value)}
                  required
                />
              </div>

              <div className="form-field">
                <label htmlFor="found-recovery-status">Recovery Status *</label>
                <select
                  id="found-recovery-status"
                  value={foundRecoveryStatus}
                  onChange={(e) => setFoundRecoveryStatus(e.target.value)}
                  required
                >
                  {RECOVERY_STATUSES.map((statusOption) => (
                    <option key={statusOption} value={statusOption}>
                      {statusOption}
                    </option>
                  ))}
                </select>
              </div>

              <div className="form-field">
                <label htmlFor="found-recovery-location">
                  Location / Room Number (Optional)
                </label>
                <input
                  id="found-recovery-location"
                  type="text"
                  maxLength={150}
                  value={foundRecoveryLocation}
                  onChange={(e) => setFoundRecoveryLocation(e.target.value)}
                  placeholder="e.g. Room 204, Main Gate Desk"
                />
              </div>

              <div className="form-field">
                <label htmlFor="finder-name">Finder Name *</label>
                <input
                  id="finder-name"
                  type="text"
                  maxLength={100}
                  value={finderName}
                  onChange={(e) => setFinderName(e.target.value)}
                  placeholder="e.g. Aarav Sharma"
                  required
                />
              </div>

              <div className="form-field">
                <label htmlFor="finder-contact">
                  Finder Contact Number (Optional, kept private)
                </label>
                <input
                  id="finder-contact"
                  type="tel"
                  maxLength={40}
                  value={finderContact}
                  onChange={(e) => setFinderContact(e.target.value)}
                  placeholder="e.g. +91 98765 43210"
                />
              </div>
            </div>

            <div className="form-field">
              <label htmlFor="found-description">Description *</label>
              <textarea
                id="found-description"
                value={foundDescription}
                onChange={(e) => setFoundDescription(e.target.value)}
                placeholder="Describe color, brand, visible stickers, condition, or any distinguishing marks..."
                required
              />
            </div>

            <div className="upload-area">
              <label htmlFor="foundItemImage" className="upload-button">
                📷 Upload Found Item Photo * (JPG, JPEG, PNG, WEBP · Max 5MB)
              </label>

              <input
                id="foundItemImage"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                hidden
                onChange={handleFoundImageChange}
              />

              {foundPreview && (
                <div className="image-preview">
                  <img src={foundPreview} alt="Found item preview" />
                  <button type="button" onClick={clearFoundImage}>
                    Remove ✕
                  </button>
                </div>
              )}
            </div>

            {reportError && <div className="feedback-banner error-banner">{reportError}</div>}
            {reportSuccess && <div className="feedback-banner success-banner">{reportSuccess}</div>}

            <div className="search-footer">
              <span>✦ Stored securely in MongoDB &amp; Cloudinary</span>
              <button type="submit" disabled={reportLoading}>
                {reportLoading ? "Uploading & Saving..." : "Submit Found Item →"}
              </button>
            </div>
          </form>
        </section>

        <section className="items-section" id="items-section">
          <div className="section-heading">
            <div>
              <span className="eyebrow">COMMUNITY BOARD</span>
              <h2>Recently found items</h2>
              <p>Items reported by people around your campus.</p>
            </div>
          </div>

          <div className="filters">
            {availableCategories.map((tab) => (
              <button
                key={tab}
                className={activeTab === tab ? "filter active-filter" : "filter"}
                onClick={() => setActiveTab(tab)}
              >
                {tab}
              </button>
            ))}
          </div>

          {itemsLoading ? (
            <div className="loading-message">Loading found items from campus database...</div>
          ) : itemsError ? (
            <div className="empty-state error-state">
              <div className="empty-icon">!</div>
              <h4>Could not load found items</h4>
              <p>{itemsError}</p>
              <button className="primary-button" onClick={fetchItems}>
                Retry
              </button>
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="empty-state">
              <div className="empty-icon">▦</div>
              <h4>
                {items.length === 0
                  ? "No found items reported yet"
                  : `No items in "${activeTab}"`}
              </h4>
              <p>
                {items.length === 0
                  ? "Be the first to report a found item using the form above."
                  : "Try selecting another category filter or view all items."}
              </p>
            </div>
          ) : (
            <div className="item-grid">
              {filteredItems.map((item) => (
                <div className="item-card" key={item.id}>
                  <div className="item-top">
                    <span className="item-category">{item.category}</span>
                    <span className="found-status">● {item.status || "Found"}</span>
                  </div>
                  <div className="item-illustration">
                    {item.imageUrl ? (
                      <img src={item.imageUrl} alt={item.name} className="item-photo" />
                    ) : (
                      <span>✧</span>
                    )}
                  </div>
                  <h3>{item.name}</h3>
                  <p>{item.description}</p>
                  <div className="item-location">
                    ⌖ {item.location}
                    {item.date ? ` · ${item.date}` : ""}
                  </div>
                  <div className="recovery-badge">
                    <span className="recovery-dot">●</span>{" "}
                    <span>{item.recoveryStatus || DEFAULT_RECOVERY_STATUS}</span>
                    {item.recoveryLocation && (
                      <span className="recovery-room"> · {item.recoveryLocation}</span>
                    )}
                  </div>
                  <button onClick={() => openItemModal(item)}>View details →</button>
                </div>
              ))}
            </div>
          )}
        </section>

        {selectedItem && (
          <div className="modal-overlay" onClick={closeItemModal}>
            <div className="modal" onClick={(e) => e.stopPropagation()}>
              <button className="close-button" onClick={closeItemModal}>
                ✕
              </button>
              <span className="eyebrow">ITEM DETAILS</span>
              <h2>{selectedItem.name}</h2>
              {selectedItem.imageUrl && (
                <div className="modal-image-wrap">
                  <img
                    src={selectedItem.imageUrl}
                    alt={selectedItem.name}
                    className="modal-photo"
                  />
                </div>
              )}
              <p>{selectedItem.description}</p>
              <p>
                <strong>Category:</strong> {selectedItem.category}
              </p>
              <p>
                <strong>Found Location:</strong> {selectedItem.location}
              </p>
              <p>
                <strong>Date Found:</strong> {selectedItem.date}
              </p>
              <p>
                <strong>Finder Name:</strong> {selectedItem.finderName || "Not provided"}
              </p>
              <div className="modal-recovery-box">
                <p>
                  <strong>Current Recovery Status:</strong>{" "}
                  {selectedItem.recoveryStatus || DEFAULT_RECOVERY_STATUS}
                </p>
                <p>
                  <strong>Custody Location / Room:</strong>{" "}
                  {selectedItem.recoveryLocation || "Not specified"}
                </p>
                <p>
                  <strong>Last Updated:</strong>{" "}
                  {formatTimestamp(selectedItem.lastUpdated || selectedItem.createdAt)}
                </p>
              </div>
              {selectedItem.score !== undefined && (
                <p>
                  <strong>AI Estimated Match:</strong> ~{selectedItem.score}% (estimate only, not
                  proof of ownership)
                </p>
              )}
              {selectedItem.reason && <p>{selectedItem.reason}</p>}

              <form className="modal-update-form" onSubmit={handleStatusUpdate}>
                <h3>Update Recovery Status</h3>
                <div className="form-field">
                  <label htmlFor="modal-recovery-status">Recovery Status</label>
                  <select
                    id="modal-recovery-status"
                    value={editRecoveryStatus}
                    onChange={(e) => setEditRecoveryStatus(e.target.value)}
                  >
                    {RECOVERY_STATUSES.map((statusOption) => (
                      <option key={statusOption} value={statusOption}>
                        {statusOption}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="form-field">
                  <label htmlFor="modal-recovery-location">
                    Location / Room Number (Optional)
                  </label>
                  <input
                    id="modal-recovery-location"
                    type="text"
                    maxLength={150}
                    value={editRecoveryLocation}
                    onChange={(e) => setEditRecoveryLocation(e.target.value)}
                    placeholder="e.g. Room 204, Security Desk"
                  />
                </div>

                {updateError && <div className="feedback-banner error-banner">{updateError}</div>}
                {updateSuccess && (
                  <div className="feedback-banner success-banner">{updateSuccess}</div>
                )}

                <button
                  type="submit"
                  className="primary-button modal-save-btn"
                  disabled={updateLoading}
                >
                  {updateLoading ? "Saving Update..." : "Save Recovery Status"}
                </button>
              </form>

              <p className="modal-note">
                Contact the campus lost-and-found desk to verify ownership and arrange collection.
              </p>
            </div>
          </div>
        )}

        <footer>Findly © 2026 · Making lost things found again.</footer>
      </main>
    </div>
  );
}

export default App;
