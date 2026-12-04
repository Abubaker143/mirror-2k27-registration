"use strict";

(function () {
  var eventLimits = {
    "Quiz": 2,
    "Paper Presentation": 2,
    "Web Designing": 2,
    "Solo Dance": 1,
    "Group Dance": 7,
    "Short Film": 2
  };
  var feePerStudent = 150;
  var maximumEvents = Object.keys(eventLimits).length;
  var maximumTeamsPerEvent = 10;
  var selectedEvents = [];
  var eventState = {};
  var participants = [];
  var nextParticipantId = 1;
  var form = document.getElementById("registration-form");
  var eventTeams = document.getElementById("event-teams");
  var selectionCount = document.getElementById("selection-count");
  var selectionHint = document.getElementById("selection-hint");
  var collegeInput = document.getElementById("college-name");
  var transactionField = document.getElementById("transaction-field");
  var transactionInput = document.getElementById("upi-last-four");
  var digitCount = document.getElementById("digit-count");
  var submitButton = form.querySelector(".submit-button");
  var feeTotal = document.getElementById("fee-total");
  var feeBreakdown = document.getElementById("fee-breakdown");
  var message = document.getElementById("form-message");
  var statsStatus = document.getElementById("stats-status");
  var receiptDownload = document.getElementById("receipt-download");
  var receiptEvent = document.getElementById("receipt-event");
  var spotIdList = document.getElementById("spot-id-list");
  var exportReceiptPdfButton = document.getElementById("download-receipt-pdf");
  var exportReceiptExcelButton = document.getElementById("download-receipt-excel");
  var lastReceipt = null;

  function slug(value) {
    return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  }

  function blankMember() {
    return {
      participantId: "",
      adding: participants.length === 0,
      showPicker: false,
      draft: { name: "", className: "", phone: "", foodChoice: "" }
    };
  }

  function blankTeam() {
    return { memberCount: 1, members: [blankMember()] };
  }

  function ensureEvent(eventName) {
    if (!eventState[eventName]) {
      eventState[eventName] = { teams: [blankTeam()] };
    }
  }

  function clearMessage() {
    message.className = "form-message";
    message.textContent = "";
    receiptDownload.hidden = true;
  }

  function showMessage(text, isError) {
    message.className = isError ? "form-message visible error" : "form-message visible";
    message.textContent = text;
  }

  async function refreshStats() {
    try {
      var response = await fetch("/api/stats", { cache: "no-store" });
      var stats = await response.json();
      if (!response.ok) throw new Error(stats.error || "Registration totals are unavailable.");
      document.getElementById("registered-total").textContent = Number(stats.total).toLocaleString("en-IN");
      document.getElementById("registered-veg").textContent = Number(stats.veg).toLocaleString("en-IN");
      document.getElementById("registered-nonveg").textContent = Number(stats.nonVeg).toLocaleString("en-IN");
      statsStatus.textContent = "Live totals across all colleges · refreshes automatically.";
    } catch (error) {
      statsStatus.textContent = error.message || "Registration totals are unavailable. Check the local server.";
    }
  }

  function getReceiptRows(receipt) {
    var selectedEvent = receiptEvent.value;
    var rows = [];
    receipt.payload.eventRegistrations.filter(function (eventRegistration) {
      return selectedEvent === "all" || eventRegistration.eventName === selectedEvent;
    }).forEach(function (eventRegistration) {
      eventRegistration.teams.forEach(function (team, teamIndex) {
        team.members.forEach(function (student) {
          var paymentMethod = receipt.payload.paymentMethod === "GPay"
            ? "GPay (last 4: " + receipt.payload.upiTransactionLastFour + ")"
            : "Cash";
          var assignment = receipt.spotAssignments.find(function (studentAssignment) {
            return identityKey(studentAssignment) === identityKey(student);
          });
          rows.push([
            receipt.payload.collegeName,
            assignment ? assignment.spotId : "",
            student.name,
            student.className,
            eventRegistration.eventName,
            "Team " + (teamIndex + 1),
            student.phone,
            student.foodChoice,
            paymentMethod + " (one-time per student)"
          ]);
        });
      });
    });
    return rows;
  }

  function downloadReceiptXlsx(receipt) {
    var headers = ["College name", "Spot ID", "Student name", "Class", "Event", "Team", "Mobile number", "Food", "Payment method"];
    var rows = [headers].concat(getReceiptRows(receipt));
    var eventName = receiptEvent.value === "all" ? "all-events" : slug(receiptEvent.value);
    window.MirrorExport.downloadXlsx(
      rows,
      "mirror-2k27-" + eventName + "-registrations.xlsx",
      "Registrations"
    );
  }

  exportReceiptPdfButton.addEventListener("click", async function () {
    if (!lastReceipt) return;
    var selectedEvent = receiptEvent.value;
    var eventName = selectedEvent === "all" ? "all-events" : slug(selectedEvent);
    var eventLabel = selectedEvent === "all" ? "All events" : selectedEvent;
    exportReceiptPdfButton.disabled = true;
    try {
      await window.MirrorExport.downloadPdf(
        getReceiptRows(lastReceipt),
        "mirror-2k27-" + eventName + "-registrations.pdf",
        "MIRROR 2K27 — Event Registration Export",
        "College-wise student and event details · " + eventLabel,
        ["College name", "Spot ID", "Student name", "Class", "Event", "Team", "Mobile number", "Food", "Payment method"]
      );
    } catch (error) {
      showMessage(error.message || "Could not create the PDF file.", true);
    } finally {
      exportReceiptPdfButton.disabled = false;
    }
  });

  exportReceiptExcelButton.addEventListener("click", function () {
    if (lastReceipt) downloadReceiptXlsx(lastReceipt);
  });

  function updateEventSelection() {
    document.querySelectorAll(".event-choice").forEach(function (button) {
      button.setAttribute("aria-pressed", String(selectedEvents.indexOf(button.dataset.event) !== -1));
    });
    selectionCount.textContent = selectedEvents.length + " / " + maximumEvents + " events selected";
    selectionHint.textContent = selectedEvents.length
      ? "Tap event cards to add or remove events. Set up teams for each selected event."
      : "Select one or more event cards to begin.";
  }

  function normalizeText(value) {
    return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");
  }

  function normalizePhone(value) {
    var digits = value.replace(/\D/g, "");
    if (digits.length === 12 && digits.slice(0, 2) === "91") digits = digits.slice(2);
    return /^[6-9]\d{9}$/.test(digits) ? digits : "";
  }

  function identityKey(student) {
    return [
      normalizeText(student.name),
      normalizeText(student.className),
      normalizePhone(student.phone)
    ].join("|");
  }

  function updateFeePreview() {
    var uniqueStudents = new Set();
    selectedEvents.forEach(function (eventName) {
      var state = eventState[eventName];
      if (!state) return;
      state.teams.forEach(function (team) {
        team.members.forEach(function (member) {
          var participant = findParticipant(member.participantId);
          if (participant) {
            uniqueStudents.add(identityKey(participant));
            return;
          }
          var draft = member.draft;
          var phone = normalizePhone(draft.phone);
          if (!draft.name.trim() || !draft.className.trim() || !phone || !draft.foodChoice) return;
          uniqueStudents.add(identityKey({
            name: draft.name,
            className: draft.className,
            phone: phone
          }));
        });
      });
    });
    var count = uniqueStudents.size;
    feeTotal.textContent = "₹" + (count * feePerStudent).toLocaleString("en-IN");
    feeBreakdown.textContent = count + " unique " + (count === 1 ? "student" : "students") +
      " × ₹" + feePerStudent + " · one payment per student across events. Previously registered students are not charged again.";
  }

  function findParticipant(participantId) {
    return participants.find(function (participant) {
      return participant.id === participantId;
    });
  }

  function createFoodButtons(eventName, teamIndex, memberIndex, member) {
    var field = document.createElement("fieldset");
    field.className = "student-food";
    var legend = document.createElement("legend");
    legend.className = "food-label";
    legend.textContent = "Food choice *";
    var buttons = document.createElement("div");
    buttons.className = "food-buttons";

    ["Veg", "Non-veg"].forEach(function (food) {
      var label = document.createElement("label");
      label.className = "food-button";
      var input = document.createElement("input");
      input.type = "radio";
      input.name = "food-" + slug(eventName) + "-" + teamIndex + "-" + memberIndex;
      input.value = food;
      input.required = true;
      input.checked = member.draft.foodChoice === food;
      input.addEventListener("change", function () {
        if (input.checked) {
      member.draft.foodChoice = food;
      updateFeePreview();
        }
      });
      var text = document.createElement("span");
      text.textContent = food === "Veg" ? "🥬 Veg" : "🍗 Non-veg";
      label.append(input, text);
      buttons.append(label);
    });
    field.append(legend, buttons);
    return field;
  }

  function makeInput(id, labelText, type, value, placeholder, maxLength) {
    var field = document.createElement("div");
    field.className = "field";
    var label = document.createElement("label");
    label.htmlFor = id;
    label.textContent = labelText;
    var input = document.createElement("input");
    input.id = id;
    input.name = "studentDetail";
    input.type = type;
    input.value = value;
    input.placeholder = placeholder;
    input.maxLength = maxLength;
    input.required = true;
    field.append(label, input);
    return { field: field, input: input };
  }

  function renderParticipant(member, eventName, teamIndex, memberIndex) {
    var row = document.createElement("div");
    row.className = "member-row";
    var number = document.createElement("span");
    number.className = "member-number";
    number.setAttribute("aria-hidden", "true");
    number.textContent = String(memberIndex + 1).padStart(2, "0");
    var content = document.createElement("div");
    content.className = "member-content";

    if (member.adding) {
      var fields = document.createElement("div");
      fields.className = "student-fields";
      var prefix = "student-" + slug(eventName) + "-" + teamIndex + "-" + memberIndex;
      var name = makeInput(prefix + "-name", "Student name *", "text", member.draft.name, "Full name", 100);
      var className = makeInput(prefix + "-class", "Class / Department *", "text", member.draft.className, "e.g. II B.Sc CS", 80);
      var phone = makeInput(prefix + "-phone", "Phone number *", "tel", member.draft.phone, "10-digit mobile number", 18);

      name.input.autocomplete = "name";
      phone.input.autocomplete = "tel";
      name.input.addEventListener("input", function () {
        member.draft.name = name.input.value;
        updateFeePreview();
      });
      className.input.addEventListener("input", function () {
        member.draft.className = className.input.value;
        updateFeePreview();
      });
      phone.input.addEventListener("input", function () {
        member.draft.phone = phone.input.value;
        updateFeePreview();
      });

      fields.append(name.field, className.field, phone.field);
      content.append(fields, createFoodButtons(eventName, teamIndex, memberIndex, member));

      var actions = document.createElement("div");
      var saveButton = document.createElement("button");
      saveButton.className = "small-button save-student-button";
      saveButton.type = "button";
      saveButton.textContent = "Save student";
      saveButton.addEventListener("click", function () {
        var student = {
          name: member.draft.name.trim().replace(/\s+/g, " "),
          className: member.draft.className.trim().replace(/\s+/g, " "),
          phone: normalizePhone(member.draft.phone),
          foodChoice: member.draft.foodChoice
        };
        if (!student.name) {
          name.input.focus();
          showMessage("Enter the student's name.", true);
          return;
        }
        if (!student.className) {
          className.input.focus();
          showMessage("Enter the student's class or department.", true);
          return;
        }
        if (!student.phone) {
          phone.input.focus();
          showMessage("Enter a valid Indian mobile number (10 digits).", true);
          return;
        }
        if (!student.foodChoice) {
          showMessage("Choose Veg or Non-veg for " + student.name + ".", true);
          return;
        }

        var key = identityKey(student);
        var existing = participants.find(function (candidate) {
          return identityKey(candidate) === key;
        });
        if (existing && existing.foodChoice !== student.foodChoice) {
          showMessage("This student's name, class and phone already exist with a different food choice. Keep one food choice per student.", true);
          return;
        }
        if (!existing) {
          student.id = "student-" + nextParticipantId;
          nextParticipantId += 1;
          participants.push(student);
          existing = student;
        }
        member.participantId = existing.id;
        member.adding = false;
        member.showPicker = false;
        clearMessage();
        renderEventTeams();
        updateFeePreview();
        updateFeePreview();
      });
      actions.append(saveButton);

      if (participants.length > 0) {
        var cancelButton = document.createElement("button");
        cancelButton.className = "small-button save-student-button";
        cancelButton.type = "button";
        cancelButton.textContent = "Cancel";
        cancelButton.addEventListener("click", function () {
          member.adding = false;
          member.draft = { name: "", className: "", phone: "", foodChoice: "" };
          renderEventTeams();
        });
        actions.append(cancelButton);
      }
      content.append(actions);
    } else {
      var participant = findParticipant(member.participantId);
      if (member.showPicker || !participant) {
        var picker = document.createElement("div");
        picker.className = "participant-select";
        var selectField = document.createElement("div");
        selectField.className = "field";
        var label = document.createElement("label");
        var selectId = "participant-" + slug(eventName) + "-" + teamIndex + "-" + memberIndex;
        label.htmlFor = selectId;
        label.textContent = "Choose a student *";
        var select = document.createElement("select");
        select.id = selectId;
        select.required = true;
        var placeholder = document.createElement("option");
        placeholder.value = "";
        placeholder.textContent = "Select from the student list";
        select.append(placeholder);
        participants.forEach(function (candidate) {
          var option = document.createElement("option");
          option.value = candidate.id;
          option.textContent = candidate.name + " · " + candidate.className + " · " + candidate.phone;
          select.append(option);
        });
        var addOption = document.createElement("option");
        addOption.value = "__add_student__";
        addOption.textContent = "Add new student…";
        select.append(addOption);
        select.value = member.participantId;
        select.addEventListener("change", function () {
          if (select.value === "__add_student__") {
            member.adding = true;
            member.showPicker = false;
            member.draft = { name: "", className: "", phone: "", foodChoice: "" };
          } else {
            member.participantId = select.value;
            member.showPicker = !select.value;
          }
          clearMessage();
          renderEventTeams();
        });
        selectField.append(label, select);
        picker.append(selectField);
        if (participant) {
          var cancelPicker = document.createElement("button");
          cancelPicker.className = "small-button";
          cancelPicker.type = "button";
          cancelPicker.textContent = "Keep student";
          cancelPicker.addEventListener("click", function () {
            member.showPicker = false;
            renderEventTeams();
          });
          picker.append(cancelPicker);
        }
        content.append(picker);
      } else {
        var summary = document.createElement("div");
        summary.className = "participant-summary";
        summary.textContent = participant.name + " · " + participant.className + " · " + participant.phone;
        var foodText = document.createElement("span");
        foodText.textContent = participant.foodChoice + " food · counted once across all selected events";
        summary.append(foodText);
        var changeButton = document.createElement("button");
        changeButton.className = "small-button";
        changeButton.type = "button";
        changeButton.textContent = "Change student";
        changeButton.addEventListener("click", function () {
          member.showPicker = true;
          renderEventTeams();
        });
        content.append(summary, changeButton);
      }
    }

    row.append(number, content);
    return row;
  }

  function renderEventTeams() {
    eventTeams.replaceChildren();
    selectedEvents.forEach(function (eventName) {
      ensureEvent(eventName);
      var state = eventState[eventName];
      var card = document.createElement("section");
      card.className = "event-team-card";
      card.setAttribute("aria-label", eventName + " team setup");

      var heading = document.createElement("div");
      heading.className = "event-team-heading";
      var titleBlock = document.createElement("div");
      var title = document.createElement("h3");
      title.className = "event-team-title";
      title.textContent = eventName;
      var limit = document.createElement("span");
      limit.className = "event-team-limit";
      limit.textContent = "Team size: 1–" + eventLimits[eventName] + " students · Up to " + maximumTeamsPerEvent + " teams";
      titleBlock.append(title, limit);

      var teamCountField = document.createElement("div");
      teamCountField.className = "team-count-field";
      var teamCountLabel = document.createElement("label");
      var teamCountId = "team-count-" + slug(eventName);
      teamCountLabel.htmlFor = teamCountId;
      teamCountLabel.textContent = "Number of teams *";
      var teamCount = document.createElement("select");
      teamCount.id = teamCountId;
      teamCount.setAttribute("aria-label", "Number of teams for " + eventName);
      for (var teamNumber = 1; teamNumber <= maximumTeamsPerEvent; teamNumber += 1) {
        var teamOption = document.createElement("option");
        teamOption.value = String(teamNumber);
        teamOption.textContent = teamNumber + (teamNumber === 1 ? " team" : " teams");
        teamCount.append(teamOption);
      }
      teamCount.value = String(state.teams.length);
      teamCount.addEventListener("change", function () {
        var newCount = Number(teamCount.value);
        state.teams.length = Math.min(state.teams.length, newCount);
        while (state.teams.length < newCount) state.teams.push(blankTeam());
        renderEventTeams();
      });
      teamCountField.append(teamCountLabel, teamCount);
      heading.append(titleBlock, teamCountField);

      var teamList = document.createElement("div");
      teamList.className = "team-list";
      state.teams.forEach(function (team, teamIndex) {
        var teamCard = document.createElement("section");
        teamCard.className = "team-card";
        teamCard.setAttribute("aria-label", eventName + " team " + (teamIndex + 1));

        var teamHeading = document.createElement("div");
        teamHeading.className = "team-heading";
        var teamTitleBlock = document.createElement("div");
        var teamTitle = document.createElement("h4");
        teamTitle.className = "team-title";
        teamTitle.textContent = "Team " + (teamIndex + 1);
        var teamHint = document.createElement("span");
        teamHint.className = "team-limit";
        teamHint.textContent = "Add each student once; reuse their saved details in other teams or events.";
        teamTitleBlock.append(teamTitle, teamHint);

        var memberCountField = document.createElement("div");
        memberCountField.className = "member-count-field";
        var memberCountLabel = document.createElement("label");
        var memberCountId = "member-count-" + slug(eventName) + "-" + teamIndex;
        memberCountLabel.htmlFor = memberCountId;
        memberCountLabel.textContent = "Members in this team *";
        var memberCount = document.createElement("select");
        memberCount.id = memberCountId;
        memberCount.setAttribute("aria-label", "Number of members in " + eventName + " team " + (teamIndex + 1));
        for (var count = 1; count <= eventLimits[eventName]; count += 1) {
          var countOption = document.createElement("option");
          countOption.value = String(count);
          countOption.textContent = count + (count === 1 ? " member" : " members");
          memberCount.append(countOption);
        }
        memberCount.value = String(team.members.length);
        memberCount.addEventListener("change", function () {
          var newCount = Number(memberCount.value);
          team.members.length = Math.min(team.members.length, newCount);
          while (team.members.length < newCount) team.members.push(blankMember());
          team.memberCount = newCount;
          renderEventTeams();
        });
        memberCountField.append(memberCountLabel, memberCount);
        teamHeading.append(teamTitleBlock, memberCountField);

        var memberList = document.createElement("div");
        memberList.className = "member-list";
        team.members.forEach(function (member, memberIndex) {
          memberList.append(renderParticipant(member, eventName, teamIndex, memberIndex));
        });
        teamCard.append(teamHeading, memberList);
        teamList.append(teamCard);
      });

      card.append(heading, teamList);
      eventTeams.append(card);
    });
    updateFeePreview();
  }

  document.querySelectorAll(".event-choice").forEach(function (button) {
    button.addEventListener("click", function () {
      var eventName = button.dataset.event;
      var selectedIndex = selectedEvents.indexOf(eventName);
      if (selectedIndex !== -1) {
        selectedEvents.splice(selectedIndex, 1);
      } else {
        selectedEvents.push(eventName);
        ensureEvent(eventName);
      }
      updateEventSelection();
      renderEventTeams();
      updateFeePreview();
      clearMessage();
    });
  });

  document.querySelectorAll('input[name="paymentMethod"]').forEach(function (radio) {
    radio.addEventListener("change", function () {
      var isGpay = radio.checked && radio.value === "GPay";
      transactionField.hidden = !isGpay;
      transactionInput.required = isGpay;
      if (!isGpay) {
        transactionInput.value = "";
        digitCount.textContent = "0 / 4";
      }
    });
  });

  transactionInput.required = false;
  transactionInput.addEventListener("input", function () {
    transactionInput.value = transactionInput.value.replace(/\D/g, "").slice(0, 4);
    digitCount.textContent = transactionInput.value.length + " / 4";
  });

  form.addEventListener("submit", async function (event) {
    event.preventDefault();
    clearMessage();
    if (!collegeInput.value.trim()) {
      collegeInput.reportValidity();
      return;
    }
    if (!selectedEvents.length) {
      showMessage("Select at least one event.", true);
      document.getElementById("events-heading").scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    if (!form.reportValidity()) return;

    var chosenPayment = form.querySelector('input[name="paymentMethod"]:checked');
    if (!chosenPayment) {
      showMessage("Choose Cash or GPay.", true);
      return;
    }

    for (var eventIndex = 0; eventIndex < selectedEvents.length; eventIndex += 1) {
      var eventName = selectedEvents[eventIndex];
      var eventKeySet = new Set();
      var teams = eventState[eventName].teams;
      for (var teamIndex = 0; teamIndex < teams.length; teamIndex += 1) {
        var members = teams[teamIndex].members;
        for (var memberIndex = 0; memberIndex < members.length; memberIndex += 1) {
          var member = members[memberIndex];
          var participant = findParticipant(member.participantId);
          if (!participant) {
            showMessage("Save or select every student in " + eventName + ", Team " + (teamIndex + 1) + ".", true);
            return;
          }
          var key = identityKey(participant);
          if (eventKeySet.has(key)) {
            showMessage(participant.name + " is listed more than once in " + eventName + ". A student can be in only one team for the same event.", true);
            return;
          }
          eventKeySet.add(key);
        }
      }
    }

    var payload = {
      collegeName: collegeInput.value.trim(),
      eventRegistrations: selectedEvents.map(function (eventName) {
        return {
          eventName: eventName,
          teams: eventState[eventName].teams.map(function (team) {
            return {
              members: team.members.map(function (member) {
                var participant = findParticipant(member.participantId);
                return {
                  name: participant.name,
                  className: participant.className,
                  phone: participant.phone,
                  foodChoice: participant.foodChoice
                };
              })
            };
          })
        };
      }),
      paymentMethod: chosenPayment.value,
      upiTransactionLastFour: chosenPayment.value === "GPay" ? transactionInput.value : null
    };

    submitButton.disabled = true;
    submitButton.textContent = "Saving registration…";
    try {
      var response = await fetch("/api/registrations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      var result = await response.json();
      if (!response.ok) {
        showMessage(result.error || "Registration could not be saved.", true);
        return;
      }
      var due = Number(result.feeDue || 0);
      var uniqueCount = Number(result.uniqueParticipantsInSubmission || 0);
      lastReceipt = {
        payload: payload,
        spotAssignments: result.spotAssignments
      };
      spotIdList.replaceChildren();
      result.spotAssignments.forEach(function (assignment) {
        var item = document.createElement("li");
        item.textContent = assignment.spotId + " — " + assignment.name;
        spotIdList.append(item);
      });
      showMessage(
        "Registration saved (" + result.registrationId + "). " + uniqueCount +
        " unique students in this submission; one-time fee due: ₹" + due +
        ". Students in multiple events are charged only once.",
        false
      );
      form.reset();
      selectedEvents = [];
      eventState = {};
      participants = [];
      nextParticipantId = 1;
      updateFeePreview();
      transactionField.hidden = true;
      transactionInput.required = false;
      digitCount.textContent = "0 / 4";
      updateEventSelection();
      renderEventTeams();
      receiptEvent.replaceChildren();
      var allEventsOption = document.createElement("option");
      allEventsOption.value = "all";
      allEventsOption.textContent = "All events";
      receiptEvent.append(allEventsOption);
      Object.keys(eventLimits).forEach(function (eventName) {
        var isIncluded = payload.eventRegistrations.some(function (eventRegistration) {
          return eventRegistration.eventName === eventName;
        });
        var option = document.createElement("option");
        option.value = eventName;
        option.textContent = isIncluded ? eventName + " only" : eventName + " (not in this registration)";
        receiptEvent.append(option);
      });
      receiptDownload.hidden = false;
      await refreshStats();
    } catch (error) {
      showMessage("Could not reach the local registration server. Run `npm.cmd start` and open http://localhost:3000.", true);
    } finally {
      submitButton.disabled = false;
      submitButton.innerHTML = 'Register teams <span aria-hidden="true">→</span>';
    }
  });

  void refreshStats();
  window.setInterval(function () { void refreshStats(); }, 30000);
}());
