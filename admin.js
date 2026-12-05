"use strict";

(function () {
  var authPanel = document.getElementById("auth-panel");
  var authForm = document.getElementById("auth-form");
  var authTitle = document.getElementById("auth-title");
  var authDescription = document.getElementById("auth-description");
  var authSubmit = document.getElementById("auth-submit");
  var authMessage = document.getElementById("auth-message");
  var confirmField = document.getElementById("confirm-field");
  var dashboard = document.getElementById("dashboard");
  var dashboardMessage = document.getElementById("dashboard-message");
  var collegeList = document.getElementById("college-list");
  var logoutButton = document.getElementById("logout-button");
  var exportEventFilter = document.getElementById("export-event-filter");
  var exportPdfButton = document.getElementById("export-pdf");
  var exportExcelButton = document.getElementById("export-excel");
  var setupRequired = false;
  var remoteAdminEnabled = false;
  var dashboardData = null;

  function showNotice(element, text, isError) {
    element.textContent = text;
    element.className = isError ? "notice error" : "notice";
    element.hidden = false;
  }

  function hideNotice(element) {
    element.hidden = true;
    element.textContent = "";
  }

  function setAuthMode(isSetup, isRemoteAdmin) {
    if (typeof isRemoteAdmin === "boolean") remoteAdminEnabled = isRemoteAdmin;
    setupRequired = isSetup;
    authTitle.textContent = isSetup ? "Create the first admin" : "Admin login";
    authDescription.textContent = isSetup
      ? "Create a 4-digit admin PIN on this computer. Admin access is restricted to localhost."
      : remoteAdminEnabled
        ? "Sign in with the secure admin password configured in the hosting dashboard."
        : "Sign in to view registration totals and college-wise student details.";
    confirmField.hidden = !isSetup;
    var passwordInput = document.getElementById("password");
    var passwordConfirm = document.getElementById("password-confirm");
    passwordInput.autocomplete = isSetup ? "new-password" : "current-password";
    passwordInput.minLength = isSetup ? 4 : remoteAdminEnabled ? 12 : 4;
    passwordInput.maxLength = isSetup ? 4 : 200;
    document.getElementById("password-label").textContent = isSetup
      ? "4-digit PIN"
      : remoteAdminEnabled
        ? "Admin password (12+ characters)"
        : "Password / PIN";
    if (isSetup) {
      passwordInput.setAttribute("pattern", "[0-9]{4}");
      passwordInput.inputMode = "numeric";
    } else {
      passwordInput.removeAttribute("pattern");
      passwordInput.inputMode = "";
    }
    passwordConfirm.required = isSetup;
    passwordConfirm.minLength = 4;
    passwordConfirm.maxLength = 4;
    document.getElementById("password-confirm-label").textContent = "Confirm 4-digit PIN";
    authSubmit.textContent = isSetup ? "Create admin account" : "Log in";
  }

  function makeCell(text, className) {
    var cell = document.createElement("td");
    if (className) cell.className = className;
    cell.textContent = text;
    return cell;
  }

  function renderCollege(college) {
    var card = document.createElement("section");
    card.className = "college-card";
    var heading = document.createElement("div");
    heading.className = "college-heading";
    var title = document.createElement("h3");
    title.textContent = college.name;
    var counts = document.createElement("span");
    counts.className = "college-counts";
    counts.textContent = college.participantCount + " unique · " + college.vegCount + " Veg · " + college.nonVegCount + " Non-veg";
    heading.append(title, counts);

    var wrap = document.createElement("div");
    wrap.className = "table-wrap";
    var table = document.createElement("table");
    var thead = document.createElement("thead");
    var headerRow = document.createElement("tr");
    ["Spot ID", "Student", "Phone", "Food", "Event / team", "Payment", "Action"].forEach(function (headingText) {
      var th = document.createElement("th");
      th.textContent = headingText;
      headerRow.append(th);
    });
    thead.append(headerRow);
    var tbody = document.createElement("tbody");

    college.participants.forEach(function (participant) {
      var row = document.createElement("tr");
      var nameCell = document.createElement("td");
      var name = document.createElement("span");
      name.className = "student-name";
      name.textContent = participant.name;
      var className = document.createElement("span");
      className.className = "student-class";
      className.textContent = participant.className;
      nameCell.append(name, className);
      row.append(makeCell(participant.spotId), nameCell, makeCell(participant.phone));

      var foodCell = document.createElement("td");
      var foodTag = document.createElement("span");
      foodTag.className = participant.foodChoice === "Veg" ? "food-tag" : "food-tag non-veg";
      foodTag.textContent = participant.foodChoice;
      foodCell.append(foodTag);
      row.append(foodCell);

      var eventsCell = document.createElement("td");
      var paymentCell = document.createElement("td");
      if (participant.participations.length) {
        participant.participations.forEach(function (participation) {
          var event = document.createElement("span");
          event.className = "participation";
          event.textContent = participation.eventName + " · Team " + participation.teamNumber;
          eventsCell.append(event);
        });
        var firstPayment = participant.participations[0];
        paymentCell.textContent = firstPayment.paymentMethod === "GPay"
          ? "GPay · •••• " + firstPayment.upiLastFour + " · one-time"
          : "Cash · one-time";
      } else {
        eventsCell.textContent = "No event details";
        paymentCell.textContent = "—";
      }
      var actionCell = document.createElement("td");
      var deleteButton = document.createElement("button");
      deleteButton.className = "delete-button";
      deleteButton.type = "button";
      deleteButton.textContent = "Delete";
      deleteButton.setAttribute("aria-label", "Delete " + participant.name + " from " + college.name);
      deleteButton.addEventListener("click", function () {
        void deleteParticipant(participant, college, deleteButton);
      });
      actionCell.append(deleteButton);
      row.append(eventsCell, paymentCell, actionCell);
      tbody.append(row);
    });
    table.append(thead, tbody);
    wrap.append(table);
    card.append(heading, wrap);
    return card;
  }

  function renderDashboard(data) {
    dashboardData = data;
    document.getElementById("total-participants").textContent = String(data.totals.participants);
    document.getElementById("veg-count").textContent = String(data.totals.veg);
    document.getElementById("nonveg-count").textContent = String(data.totals.nonVeg);
    document.getElementById("fee-total").textContent = "₹" + Number(data.totals.fees).toLocaleString("en-IN");
    document.getElementById("fee-detail").textContent =
      "Cash ₹" + Number(data.totals.cashFees).toLocaleString("en-IN") +
      " · GPay ₹" + Number(data.totals.gpayFees).toLocaleString("en-IN");
    collegeList.replaceChildren();
    if (!data.colleges.length) {
      var empty = document.createElement("div");
      empty.className = "panel empty-state";
      empty.textContent = "No registrations have been submitted yet.";
      collegeList.append(empty);
      updateExportButtons();
      return;
    }
    data.colleges.forEach(function (college) {
      collegeList.append(renderCollege(college));
    });
    updateExportButtons();
  }

  async function deleteParticipant(participant, college, button) {
    var confirmation = "Delete " + participant.name + " from " + college.name +
      "?\nThis removes the student from all their events and updates the fee totals. This cannot be undone.";
    if (!window.confirm(confirmation)) return;
    button.disabled = true;
    hideNotice(dashboardMessage);
    try {
      var response = await fetch("/api/admin/participants/" + encodeURIComponent(participant.id), {
        method: "DELETE",
        credentials: "same-origin"
      });
      var result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not delete the student.");
      if (!await loadDashboard()) {
        throw new Error("Student was deleted, but the dashboard could not refresh. Use Refresh to reload.");
      }
      showNotice(dashboardMessage, participant.name + " was deleted.", false);
    } catch (error) {
      button.disabled = false;
      showNotice(dashboardMessage, error.message || "Could not reach the registration server.", true);
    }
  }

  function getExportRows() {
    if (!dashboardData) return [];
    var selectedEvent = exportEventFilter.value;
    var rows = [];
    dashboardData.colleges.forEach(function (college) {
      college.participants.forEach(function (participant) {
        participant.participations.forEach(function (participation) {
          if (selectedEvent !== "all" && participation.eventName !== selectedEvent) return;
          var firstPayment = participant.participations[0];
          var paymentMethod = firstPayment.paymentMethod === "GPay"
            ? "GPay (last 4: " + firstPayment.upiLastFour + ")"
            : "Cash";
          rows.push([
            college.name,
            participant.spotId,
            participant.name,
            participant.className,
            participation.eventName,
            "Team " + participation.teamNumber,
            participant.phone,
            participant.foodChoice,
            paymentMethod + " (one-time student fee)"
          ]);
        });
      });
    });
    return rows;
  }

  function updateExportButtons() {
    var disabled = getExportRows().length === 0;
    exportPdfButton.disabled = disabled;
    exportExcelButton.disabled = disabled;
  }

  function downloadExportXlsx(rows) {
    var headers = ["College name", "Spot ID", "Student name", "Class", "Event", "Team", "Mobile number", "Food", "Payment method"];
    var workbookRows = [headers].concat(rows);
    var eventName = exportEventFilter.value === "all"
      ? "all-events"
      : exportEventFilter.value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    window.MirrorExport.downloadXlsx(
      workbookRows,
      "mirror-2k27-" + eventName + "-college-registrations.xlsx",
      "Registrations"
    );
  }

  async function downloadExportPdf() {
    var rows = getExportRows();
    if (!rows.length) return;
    var selectedEvent = exportEventFilter.value;
    var eventName = selectedEvent === "all"
      ? "all-events"
      : selectedEvent.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    var eventLabel = selectedEvent === "all" ? "All events" : selectedEvent;
    exportPdfButton.disabled = true;
    try {
      await window.MirrorExport.downloadPdf(
        rows,
        "mirror-2k27-" + eventName + "-college-registrations.pdf",
        "MIRROR 2K27 — College-wise Event Registrations",
        eventLabel + " · " + rows.length + " student-event entries",
        ["College name", "Spot ID", "Student name", "Class", "Event", "Team", "Mobile number", "Food", "Payment method"]
      );
    } catch (error) {
      showNotice(dashboardMessage, error.message || "Could not create the PDF file.", true);
    } finally {
      updateExportButtons();
    }
  }

  async function loadDashboard() {
    hideNotice(dashboardMessage);
    try {
      var response = await fetch("/api/admin/summary", { credentials: "same-origin" });
      var result = await response.json();
      if (response.status === 401) {
        var statusResponse = await fetch("/api/admin/status", { credentials: "same-origin" });
        var status = await statusResponse.json();
        if (statusResponse.ok) setAuthMode(status.setupRequired, status.remoteAdminEnabled);
        dashboard.hidden = true;
        authPanel.hidden = false;
        logoutButton.hidden = true;
        return false;
      }
      if (!response.ok) throw new Error(result.error || "Could not load dashboard.");
      renderDashboard(result);
      authPanel.hidden = true;
      dashboard.hidden = false;
      logoutButton.hidden = false;
      return true;
    } catch (error) {
      showNotice(dashboardMessage, error.message || "Could not load dashboard data.", true);
      return false;
    }
  }

  authForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    hideNotice(authMessage);
    if (!authForm.reportValidity()) return;
    var password = document.getElementById("password").value;
    var passwordConfirm = document.getElementById("password-confirm").value;
    if (setupRequired && password !== passwordConfirm) {
      showNotice(authMessage, "The passwords do not match.", true);
      return;
    }
    authSubmit.disabled = true;
    authSubmit.textContent = setupRequired ? "Creating account…" : "Signing in…";
    try {
      var response = await fetch(setupRequired ? "/api/admin/setup" : "/api/admin/login", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: document.getElementById("username").value.trim(),
          password: password
        })
      });
      var result = await response.json();
      if (!response.ok) throw new Error(result.error || "Authentication failed.");
      authForm.reset();
      await loadDashboard();
    } catch (error) {
      showNotice(authMessage, error.message || "Could not reach the registration server.", true);
    } finally {
      authSubmit.disabled = false;
      authSubmit.textContent = setupRequired ? "Create admin account" : "Log in";
    }
  });

  logoutButton.addEventListener("click", async function () {
    try {
      var response = await fetch("/api/admin/logout", {
        method: "POST",
        credentials: "same-origin"
      });
      if (!response.ok) throw new Error("Could not log out.");
      dashboard.hidden = true;
      logoutButton.hidden = true;
      authPanel.hidden = false;
      setAuthMode(false);
    } catch (error) {
      showNotice(dashboardMessage, error.message, true);
    }
  });

  document.getElementById("refresh-button").addEventListener("click", function () {
    void loadDashboard();
  });

  exportEventFilter.addEventListener("change", updateExportButtons);
  exportPdfButton.addEventListener("click", downloadExportPdf);
  exportExcelButton.addEventListener("click", function () {
    var rows = getExportRows();
    if (rows.length) downloadExportXlsx(rows);
  });

  async function initialize() {
    try {
      var statusResponse = await fetch("/api/admin/status", { credentials: "same-origin" });
      var status = await statusResponse.json();
      if (!statusResponse.ok) throw new Error(status.error || "Could not check admin setup.");
      setAuthMode(status.setupRequired, status.remoteAdminEnabled);
      await loadDashboard();
    } catch (error) {
      setAuthMode(false);
      showNotice(authMessage, error.message || "Could not reach the registration server.", true);
    }
  }

  void initialize();
}());
