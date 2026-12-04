"use strict";

(function (root, factory) {
  var utility = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = utility;
  if (root) root.MirrorExport = utility;
}(typeof window !== "undefined" ? window : globalThis, function () {
  var encoder = new TextEncoder();
  var crcTable = new Uint32Array(256);
  for (var tableIndex = 0; tableIndex < 256; tableIndex += 1) {
    var tableValue = tableIndex;
    for (var bit = 0; bit < 8; bit += 1) {
      tableValue = (tableValue & 1) ? (0xedb88320 ^ (tableValue >>> 1)) : (tableValue >>> 1);
    }
    crcTable[tableIndex] = tableValue >>> 0;
  }

  function xmlEscape(value) {
    return String(value == null ? "" : value)
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  function columnName(index) {
    var name = "";
    var value = index + 1;
    while (value > 0) {
      var remainder = (value - 1) % 26;
      name = String.fromCharCode(65 + remainder) + name;
      value = Math.floor((value - 1) / 26);
    }
    return name;
  }

  function checksum(bytes) {
    var crc = 0xffffffff;
    for (var index = 0; index < bytes.length; index += 1) {
      crc = crcTable[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function write16(view, offset, value) {
    view.setUint16(offset, value, true);
  }

  function write32(view, offset, value) {
    view.setUint32(offset, value >>> 0, true);
  }

  function zipFiles(files) {
    var localParts = [];
    var centralParts = [];
    var localOffset = 0;

    files.forEach(function (file) {
      var nameBytes = encoder.encode(file.name);
      var dataBytes = encoder.encode(file.contents);
      var crc = checksum(dataBytes);
      var localHeader = new Uint8Array(30 + nameBytes.length);
      var localView = new DataView(localHeader.buffer);
      write32(localView, 0, 0x04034b50);
      write16(localView, 4, 20);
      write16(localView, 6, 0x0800);
      write16(localView, 8, 0);
      write16(localView, 10, 0);
      write16(localView, 12, 0);
      write32(localView, 14, crc);
      write32(localView, 18, dataBytes.length);
      write32(localView, 22, dataBytes.length);
      write16(localView, 26, nameBytes.length);
      write16(localView, 28, 0);
      localHeader.set(nameBytes, 30);
      localParts.push(localHeader, dataBytes);

      var centralHeader = new Uint8Array(46 + nameBytes.length);
      var centralView = new DataView(centralHeader.buffer);
      write32(centralView, 0, 0x02014b50);
      write16(centralView, 4, 20);
      write16(centralView, 6, 20);
      write16(centralView, 8, 0x0800);
      write16(centralView, 10, 0);
      write16(centralView, 12, 0);
      write16(centralView, 14, 0);
      write32(centralView, 16, crc);
      write32(centralView, 20, dataBytes.length);
      write32(centralView, 24, dataBytes.length);
      write16(centralView, 28, nameBytes.length);
      write16(centralView, 30, 0);
      write16(centralView, 32, 0);
      write16(centralView, 34, 0);
      write16(centralView, 36, 0);
      write32(centralView, 38, 0);
      write32(centralView, 42, localOffset);
      centralHeader.set(nameBytes, 46);
      centralParts.push(centralHeader);
      localOffset += localHeader.length + dataBytes.length;
    });

    var centralOffset = localOffset;
    var centralSize = centralParts.reduce(function (total, part) { return total + part.length; }, 0);
    var endRecord = new Uint8Array(22);
    var endView = new DataView(endRecord.buffer);
    write32(endView, 0, 0x06054b50);
    write16(endView, 4, 0);
    write16(endView, 6, 0);
    write16(endView, 8, files.length);
    write16(endView, 10, files.length);
    write32(endView, 12, centralSize);
    write32(endView, 16, centralOffset);
    write16(endView, 20, 0);

    var parts = localParts.concat(centralParts, [endRecord]);
    var totalLength = parts.reduce(function (total, part) { return total + part.length; }, 0);
    var archive = new Uint8Array(totalLength);
    var offset = 0;
    parts.forEach(function (part) {
      archive.set(part, offset);
      offset += part.length;
    });
    return archive;
  }

  function buildXlsx(rows, sheetName) {
    var name = String(sheetName || "Registrations").replace(/[\[\]:*?/\\]/g, " ").slice(0, 31) || "Registrations";
    var rowXml = rows.map(function (row, rowIndex) {
      var rowNumber = rowIndex + 1;
      var cells = row.map(function (value, columnIndex) {
        var cellReference = columnName(columnIndex) + rowNumber;
        return '<c r="' + cellReference + '" t="inlineStr"><is><t xml:space="preserve">' +
          xmlEscape(value) + "</t></is></c>";
      }).join("");
      return '<row r="' + rowNumber + '">' + cells + "</row>";
    }).join("");
    var worksheet = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      "<sheetData>" + rowXml + "</sheetData></worksheet>";
    var workbook = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets><sheet name="' + xmlEscape(name) + '" sheetId="1" r:id="rId1"/></sheets></workbook>';
    var files = [
      {
        name: "[Content_Types].xml",
        contents: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
          '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
          "</Types>"
      },
      {
        name: "_rels/.rels",
        contents: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
          "</Relationships>"
      },
      { name: "xl/workbook.xml", contents: workbook },
      {
        name: "xl/_rels/workbook.xml.rels",
        contents: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
          "</Relationships>"
      },
      { name: "xl/worksheets/sheet1.xml", contents: worksheet }
    ];
    return zipFiles(files);
  }

  function downloadXlsx(rows, filename, sheetName) {
    var file = new Blob([buildXlsx(rows, sheetName)], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    });
    var url = URL.createObjectURL(file);
    var link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function concatenateBytes(parts) {
    var length = parts.reduce(function (total, part) { return total + part.length; }, 0);
    var result = new Uint8Array(length);
    var offset = 0;
    parts.forEach(function (part) {
      result.set(part, offset);
      offset += part.length;
    });
    return result;
  }

  function buildPdf(jpegPages) {
    var chunks = [encoder.encode("%PDF-1.4\n")];
    var offsets = [];
    var byteLength = chunks[0].length;
    var pageIds = jpegPages.map(function (_, index) { return 3 + index * 3; });

    function addObject(id, parts) {
      var objectParts = [encoder.encode(id + " 0 obj\n")].concat(parts, [encoder.encode("\nendobj\n")]);
      offsets[id] = byteLength;
      objectParts.forEach(function (part) {
        chunks.push(part);
        byteLength += part.length;
      });
    }

    addObject(1, [encoder.encode("<< /Type /Catalog /Pages 2 0 R >>")]);
    addObject(2, [encoder.encode("<< /Type /Pages /Kids [" +
      pageIds.map(function (id) { return id + " 0 R"; }).join(" ") +
      "] /Count " + pageIds.length + " >>")]);

    jpegPages.forEach(function (jpegBytes, index) {
      var pageId = pageIds[index];
      var imageId = pageId + 1;
      var contentId = pageId + 2;
      var pageContent = encoder.encode("q\n595 0 0 842 0 0 cm\n/Im0 Do\nQ");
      var image = jpegBytes instanceof Uint8Array ? jpegBytes : new Uint8Array(jpegBytes);
      addObject(pageId, [encoder.encode(
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] " +
        "/Resources << /XObject << /Im0 " + imageId + " 0 R >> >> " +
        "/Contents " + contentId + " 0 R >>"
      )]);
      addObject(imageId, [
        encoder.encode("<< /Type /XObject /Subtype /Image /Width 1240 /Height 1754 " +
          "/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " +
          image.length + " >>\nstream\n"),
        image,
        encoder.encode("\nendstream")
      ]);
      addObject(contentId, [
        encoder.encode("<< /Length " + pageContent.length + " >>\nstream\n"),
        pageContent,
        encoder.encode("\nendstream")
      ]);
    });

    var xrefOffset = byteLength;
    var objectCount = 3 + jpegPages.length * 3;
    var xref = "xref\n0 " + objectCount + "\n0000000000 65535 f \n";
    for (var objectId = 1; objectId < objectCount; objectId += 1) {
      xref += String(offsets[objectId]).padStart(10, "0") + " 00000 n \n";
    }
    chunks.push(encoder.encode(xref +
      "trailer\n<< /Size " + objectCount + " /Root 1 0 R >>\n" +
      "startxref\n" + xrefOffset + "\n%%EOF\n"));
    return concatenateBytes(chunks);
  }

  function wrapText(context, value, maxWidth, maxLines) {
    var words = String(value == null ? "" : value).split(/\s+/);
    var lines = [];
    var line = "";
    words.forEach(function (word) {
      var candidate = line ? line + " " + word : word;
      if (context.measureText(candidate).width <= maxWidth || !line) {
        line = candidate;
      } else {
        lines.push(line);
        line = word;
      }
    });
    if (line) lines.push(line);
    if (lines.length > maxLines) {
      lines = lines.slice(0, maxLines);
      var lastLine = Array.from(lines[maxLines - 1]);
      while (lastLine.length && context.measureText(lastLine.join("") + "…").width > maxWidth) {
        lastLine.pop();
      }
      lines[maxLines - 1] = lastLine.join("") + "…";
    }
    return lines;
  }

  function renderPdfPage(rows, headers, title, subtitle, pageNumber, pageCount) {
    var canvas = document.createElement("canvas");
    canvas.width = 1240;
    canvas.height = 1754;
    var context = canvas.getContext("2d");
    if (!context) throw new Error("Could not prepare the PDF page.");

    var tableX = 60;
    var tableY = 218;
    var headerHeight = 54;
    var rowHeight = 53;
    var columnWidths = [150, 70, 145, 85, 145, 80, 135, 80, 230];
    var tableWidth = columnWidths.reduce(function (total, width) { return total + width; }, 0);
    var columnNames = headers.map(function (header) { return String(header); });

    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#5e2587";
    context.font = "700 32px Arial, 'Nirmala UI', 'Noto Sans Tamil', sans-serif";
    context.fillText(title, tableX, 76, tableWidth);
    context.fillStyle = "#5f5968";
    context.font = "18px Arial, 'Nirmala UI', 'Noto Sans Tamil', sans-serif";
    context.fillText(subtitle, tableX, 112, tableWidth);
    context.fillText("Generated " + new Date().toLocaleString("en-IN"), tableX, 144, tableWidth);

    context.fillStyle = "#f0e9f8";
    context.fillRect(tableX, tableY, tableWidth, headerHeight);
    context.font = "700 16px Arial, 'Nirmala UI', 'Noto Sans Tamil', sans-serif";
    context.fillStyle = "#342640";
    var x = tableX;
    columnNames.forEach(function (header, index) {
      var lines = wrapText(context, header, columnWidths[index] - 16, 2);
      lines.forEach(function (line, lineIndex) {
        context.fillText(line, x + 8, tableY + 19 + lineIndex * 19);
      });
      x += columnWidths[index];
    });

    var visibleRows = rows.length ? rows : [["No registrations found for this selection."]];
    context.font = "16px Arial, 'Nirmala UI', 'Noto Sans Tamil', sans-serif";
    visibleRows.forEach(function (row, rowIndex) {
      var y = tableY + headerHeight + rowIndex * rowHeight;
      context.fillStyle = rowIndex % 2 === 0 ? "#ffffff" : "#faf8fc";
      context.fillRect(tableX, y, tableWidth, rowHeight);
      context.strokeStyle = "#d8d1df";
      context.lineWidth = 1;
      context.strokeRect(tableX, y, tableWidth, rowHeight);
      if (!rows.length) {
        context.fillStyle = "#342640";
        context.fillText(row[0], tableX + 10, y + 31, tableWidth - 20);
        return;
      }
      var cellX = tableX;
      row.forEach(function (value, columnIndex) {
        var cellWidth = columnWidths[columnIndex];
        context.save();
        context.beginPath();
        context.rect(cellX + 4, y + 2, cellWidth - 8, rowHeight - 4);
        context.clip();
        context.fillStyle = "#191521";
        var lines = wrapText(context, value, cellWidth - 16, 2);
        var firstBaseline = y + rowHeight / 2 - (lines.length - 1) * 10;
        lines.forEach(function (line, lineIndex) {
          context.fillText(line, cellX + 8, firstBaseline + lineIndex * 20);
        });
        context.restore();
        cellX += cellWidth;
      });
    });

    context.fillStyle = "#655d6c";
    context.font = "15px Arial, 'Nirmala UI', 'Noto Sans Tamil', sans-serif";
    context.textAlign = "right";
    context.fillText("Page " + pageNumber + " of " + pageCount, tableX + tableWidth, 1710);
    context.textAlign = "left";
    return canvas;
  }

  function canvasToJpeg(canvas) {
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (blob) {
        if (!blob) {
          reject(new Error("Could not encode the PDF page."));
          return;
        }
        blob.arrayBuffer().then(function (buffer) {
          resolve(new Uint8Array(buffer));
        }, reject);
      }, "image/jpeg", 0.9);
    });
  }

  async function downloadPdf(rows, filename, title, subtitle, headers) {
    var rowsPerPage = 26;
    var pageCount = Math.max(1, Math.ceil(rows.length / rowsPerPage));
    var pages = [];
    for (var pageIndex = 0; pageIndex < pageCount; pageIndex += 1) {
      var pageRows = rows.slice(pageIndex * rowsPerPage, (pageIndex + 1) * rowsPerPage);
      pages.push(await canvasToJpeg(renderPdfPage(
        pageRows,
        headers,
        title,
        subtitle,
        pageIndex + 1,
        pageCount
      )));
    }
    var file = new Blob([buildPdf(pages)], { type: "application/pdf" });
    var url = URL.createObjectURL(file);
    var link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  return {
    buildPdf: buildPdf,
    buildXlsx: buildXlsx,
    downloadPdf: downloadPdf,
    downloadXlsx: downloadXlsx
  };
}));
