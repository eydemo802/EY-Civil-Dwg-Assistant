"use strict";

const DEFAULT_LEVEL_TOLERANCE = 0.001;

function normalizeText(value) {
    return String(value || "")
        .trim()
        .toUpperCase()
        .replace(/\s+/g, " ");
}

function getElementText(result) {
    return normalizeText([
        result?.referenceElement,
        result?.sourceText
    ].filter(Boolean).join(" "));
}

function isColumn(result) {
    return !result?.isDeduction && /\bCOLUMN\b/.test(getElementText(result));
}

function isSlab(result) {
    const text = getElementText(result);
    return !result?.isDeduction && /\bSLAB\b/.test(text) && !/\bSLAB\s+OPENING\b/.test(text);
}

function getNumericDimension(result, names) {
    for (const name of names) {
        const item = result?.normalizedDimensions?.[name];
        const raw = item && typeof item === "object" ? item.value : item;
        const value = Number(raw);
        if (Number.isFinite(value) && value > 0) return value;
    }

    const aliases = names.map(name => name.toLowerCase());
    for (const [key, item] of Object.entries(result?.providedDimensions || {})) {
        const normalizedKey = String(key).toLowerCase().replace(/[^a-z0-9]/g, "");
        if (!aliases.some(alias => normalizedKey === alias.replace(/[^a-z0-9]/g, ""))) continue;
        const raw = item && typeof item === "object" ? item.value : item;
        const unit = item && typeof item === "object"
            ? String(item.unit || "mm").toLowerCase()
            : "mm";
        let value = Number(raw);
        if (!Number.isFinite(value) || value <= 0) continue;
        if (unit === "mm") value /= 1000;
        else if (unit === "cm") value /= 100;
        return value;
    }

    return null;
}

function getReferenceLevel(result) {
    const value = Number(result?.toRefLevel ?? result?.fromRefLevel);
    return Number.isFinite(value) ? value : null;
}

function parseGrid(value) {
    const text = String(value || "")
        .trim()
        .replace(/\s+/g, "")
        .toUpperCase();

    let match = text.match(/^([A-Z]{1,4})\/(\d+)TO(\d+)$/);
    if (match) {
        const first = Number(match[2]);
        const second = Number(match[3]);
        return { alpha: match[1], start: Math.min(first, second), end: Math.max(first, second) };
    }

    match = text.match(/^([A-Z]{1,4})[\/-]?(\d+)$/);
    if (match) {
        const number = Number(match[2]);
        return { alpha: match[1], start: number, end: number };
    }

    return null;
}

function gridsOverlap(columnGrid, slabGrid) {
    const column = parseGrid(columnGrid);
    const slab = parseGrid(slabGrid);
    if (!column || !slab) return false;
    if (column.alpha !== slab.alpha) return false;
    return column.start <= slab.end && slab.start <= column.end;
}

function makeDimension(value) {
    return { value, unit: "m" };
}

function createDeduction(column, slab, metadata = {}) {
    const length = getNumericDimension(column, ["length"]);
    const width = getNumericDimension(column, ["width", "breadth"]);
    const slabDepth = getNumericDimension(slab, ["height", "depth", "thickness", "outerHeight"]);
    const count = Number(column.count) > 0 ? Number(column.count) : 1;
    const level = getReferenceLevel(column);

    if (![length, width, slabDepth, level].every(Number.isFinite)) return null;

    const volume = length * width * slabDepth * count;
    if (!Number.isFinite(volume) || volume <= 0) return null;

    const referenceElement = String(column.referenceElement || "Column").trim();
    const sourceText = [
        `AUTO DEDUCTION - ${referenceElement}`,
        `Length ${length} m X Width ${width} m X Height ${slabDepth} m`,
        column.concreteGradeLabel || (column.concreteGrade ? `M${column.concreteGrade}` : ""),
        column.gridLocation || "",
        Number(level).toFixed(3)
    ].filter(Boolean).join(" - ");

    return {
        ...column,
        sourceText,
        referenceElement,
        entryType: "Deduction",
        isDeduction: true,
        isAutoOverlapDeduction: true,
        overlapType: "COLUMN_SLAB",
        deductionReason: `Column-slab overlap at RL ${Number(level).toFixed(3)}`,
        sourceColumn: referenceElement,
        sourceSlab: String(slab.referenceElement || "Slab").trim(),
        sourceColumnPdf: column.pdfFileName || "",
        sourceSlabPdf: slab.pdfFileName || "",
        pdfFileName: column.pdfFileName || slab.pdfFileName || metadata.approvedDrawingNumber || "",
        count,
        fromRefLevel: level,
        toRefLevel: level,
        topLevel: level,
        bottomLevel: level - slabDepth,
        gridLocation: column.gridLocation || "",
        providedDimensions: {
            ...(column.providedDimensions || {}),
            length: makeDimension(length),
            width: makeDimension(width),
            height: makeDimension(slabDepth)
        },
        normalizedDimensions: {
            ...(column.normalizedDimensions || {}),
            length: makeDimension(length),
            width: makeDimension(width),
            height: makeDimension(slabDepth)
        },
        volume: -Math.abs(volume),
        area: 0,
        sideFaceArea: 0,
        topFaceArea: 0,
        bottomFaceArea: 0,
        outerSideArea: 0,
        innerSideArea: 0,
        shutteringArea: 0,
        shutteringRuleApplied: "",
        shutteringStatus: "Not Applicable",
        shutteringReviewReason: "Automatic column-slab concrete overlap deduction",
        matchType: "COLUMN_SLAB_AUTO_DEDUCTION",
        matchScore: 100,
        concreteGrade: column.concreteGrade,
        concreteGradeLabel: column.concreteGradeLabel,
        concreteCategory: column.concreteCategory,
        autoDeductionKey: [
            normalizeText(metadata.building),
            normalizeText(referenceElement),
            normalizeText(column.gridLocation),
            Number(level).toFixed(3),
            normalizeText(slab.referenceElement),
            normalizeText(slab.gridLocation)
        ].join("|")
    };
}

function generateColumnSlabDeductions(results = [], metadata = {}, options = {}) {
    const tolerance = Number.isFinite(Number(options.levelTolerance))
        ? Number(options.levelTolerance)
        : DEFAULT_LEVEL_TOLERANCE;
    const columns = results.filter(isColumn);
    const slabs = results.filter(isSlab);
    const deductions = [];
    const generatedKeys = new Set(
        results
            .filter(item => item?.isAutoOverlapDeduction && item?.autoDeductionKey)
            .map(item => item.autoDeductionKey)
    );

    for (const column of columns) {
        const columnLevel = getReferenceLevel(column);
        if (!Number.isFinite(columnLevel) || !column.gridLocation) continue;

        for (const slab of slabs) {
            const slabLevel = getReferenceLevel(slab);
            if (!Number.isFinite(slabLevel)) continue;
            if (Math.abs(columnLevel - slabLevel) > tolerance) continue;
            if (!gridsOverlap(column.gridLocation, slab.gridLocation)) continue;

            const deduction = createDeduction(column, slab, metadata);
            if (!deduction || generatedKeys.has(deduction.autoDeductionKey)) continue;
            generatedKeys.add(deduction.autoDeductionKey);
            deductions.push(deduction);
        }
    }

    return deductions;
}

module.exports = {
    generateColumnSlabDeductions,
    gridsOverlap,
    parseGrid,
    isColumn,
    isSlab
};
