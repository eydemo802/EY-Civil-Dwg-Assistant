const {
    detectLeaderTarget
} = require(
    "./geometry/leaderLineDetector"
);

const {
    detectMemberGeometry
} = require(
    "./geometry/memberGeometryLocator"
);

const {
    detectGridCandidates
} = require(
    "./grid/gridDetector"
);

const {
    buildGridAxes,
    getPageGridModel
} = require(
    "./grid/gridAxisBuilder"
);

const {
    locateGrid
} = require(
    "./grid/gridLocatorEngine"
);

const {
    createElementAnchor
} = require(
    "./grid/elementLocatorEngine"
);

const {
    parsePdfFile
} = require(
    "./pdfParser"
);

const {
    extractAnnotations,
    extractReferenceLevels,
    buildReferenceLevelBands,
    getReferencePageModel,
    assignReferenceLevelBand
} = require(
    "./parser/annotationExtractionEngine"
);

const {
    calculateQuantities
} = require(
    "./engine/batchQuantityEngine"
);

const {
    generateWorkbook
} = require(
    "./excelGenerator"
);

function getAnnotationPageNumber(
    annotationInfo
) {

    return Number(
        annotationInfo?.pageNumber ||
        annotationInfo?.page ||
        1
    );
}

function extractAnnotationOverrides(sourceText) {
    const text = String(sourceText || "")
        .replace(/[–—−]/g, "-")
        .replace(/×/g, "x")
        .trim();

    if (!text) {
        return { gridLocation: "", rl: null };
    }

    /*
     * Structured annotation suffix:
     *   ... - M30 - [GRID] - [RL]
     *
     * The segment immediately after Grade is treated as the explicit Grid,
     * whatever its text is (for example A 1, C4, N/A, BETWEEN A AND B).
     * The following numeric segment is treated as the explicit RL.
     * If the suffix is absent, existing coordinate/reference logic remains the fallback.
     */
    const gradeMatch = text.match(
        /(?:^|\s-\s|\s)M\s*\d+(?:\.\d+)?(?=\s|$)/i
    );

    if (!gradeMatch) {
        return { gridLocation: "", rl: null };
    }

    const afterGrade = text.slice(
        gradeMatch.index + gradeMatch[0].length
    );

    // Grade - Grid - RL. The Grid is any non-empty text between delimiters.
    const gridAndRlMatch = afterGrade.match(
        /^\s*-\s*(.*?)\s*-\s*(-?\d+(?:\.\d+)?)(?=\s|$)/
    );

    if (gridAndRlMatch) {
        const gridLocation = String(gridAndRlMatch[1] || "").trim();
        const rl = Number(gridAndRlMatch[2]);
        return {
            gridLocation,
            rl: Number.isFinite(rl) ? rl : null
        };
    }

    // Grade - Grid, with no explicit RL. Preserve any intentional Grid value.
    const gridOnlyMatch = afterGrade.match(
        /^\s*-\s*(.+?)\s*$/
    );

    if (gridOnlyMatch) {
        return {
            gridLocation: String(gridOnlyMatch[1] || "").trim(),
            rl: null
        };
    }

    return { gridLocation: "", rl: null };
}

function extractManualGridFromAnnotation(sourceText) {
    return extractAnnotationOverrides(sourceText).gridLocation;
}

function findAnnotationInfo(
    annotations,
    sourceText
) {

    return (
        annotations.find(
            item =>
                item.annotation ===
                sourceText
        ) ||
        null
    );
}

function createAnnotationFallbackAnchor(
    annotationInfo
) {

    if (!annotationInfo) {

        return {

            x: 0,

            y: 0,

            width: 0,

            height: 0,

            pageNumber: 1,

            anchorSource:
                "not-found"
        };
    }

    return {

        x:
            Number(
                annotationInfo.x ||
                0
            ),

        y:
            Number(
                annotationInfo.y ||
                0
            ),

        width:
            Number(
                annotationInfo.width ||
                0
            ),

        height:
            Number(
                annotationInfo.height ||
                0
            ),

        pageNumber:
            getAnnotationPageNumber(
                annotationInfo
            ),

        anchorSource:
            "annotation-fallback"
    };
}

function getNormalizedDimensionValue(
    result,
    dimensionName
) {
    const dimension =
        result.normalizedDimensions?.[
            dimensionName
        ];

    const rawValue =
        dimension &&
        typeof dimension === "object"
            ? dimension.value
            : dimension;

    const numericValue =
        Number(rawValue);

    return Number.isFinite(numericValue)
        ? numericValue
        : null;
}

function getExpectedVerticalSpan(result) {
    return (
        getNormalizedDimensionValue(
            result,
            "height"
        ) ??
        getNormalizedDimensionValue(
            result,
            "depth"
        ) ??
        getNormalizedDimensionValue(
            result,
            "outerHeight"
        )
    );
}

function getReferenceAllocationKey(
    result,
    pageNumber,
    expectedHeight
) {
    if (
        result.isDeduction ||
        !Number.isFinite(expectedHeight) ||
        expectedHeight <= 0
    ) {
        return null;
    }

    return [
        pageNumber,
        result.shapeId || result.shape || "shape",
        result.referenceElement || "element",
        Number(expectedHeight).toFixed(3)
    ].join("|");
}

async function processSinglePdf(
    filePath,
    originalName,
    uploadMetadata = {},
    generateExcel = true
) {

    //-----------------------------------
    // STEP 1 - PARSE PDF
    //-----------------------------------

    const pdf =
        await parsePdfFile(
            filePath,
            originalName
        );

    //-----------------------------------
    // STEP 2 - DETECT GRID CANDIDATES
    //-----------------------------------

    const gridCandidates =
        detectGridCandidates(
            pdf.textItems
        );

    //-----------------------------------
    // STEP 3 - BUILD GRID MODEL
    //-----------------------------------

    const gridModel =
        buildGridAxes(
            gridCandidates,
            {

                alignmentTolerance:
                    8,

                minimumAlphaLabels:
                    2,

                minimumNumericLabels:
                    1
            }
        );

    //-----------------------------------
    // STEP 4 - EXTRACT ANNOTATIONS
    //-----------------------------------

    const annotations =
        extractAnnotations(
            pdf.textItems
        );

    //-----------------------------------
    // STEP 4A - EXTRACT REFERENCE LEVELS
    //-----------------------------------
    const referenceLevels =
        extractReferenceLevels(
            pdf.textItems,
            { yTolerance: 6 }
        );

    const referenceLevelModel =
        buildReferenceLevelBands(
            referenceLevels
        );

    console.log(
        "PRIMARY REFERENCE LEVELS:",
        JSON.stringify(referenceLevels, null, 4)
    );
    console.log(
        "REFERENCE LEVEL MODEL:",
        JSON.stringify(referenceLevelModel, null, 4)
    );

    //-----------------------------------
    // STEP 5 - CALCULATE QUANTITIES
    //-----------------------------------

    const batchResult =
        calculateQuantities(
            annotations.map(
                item =>
                    item.annotation
            )
        );

    //-----------------------------------
    // STEP 6 - ENRICH SUCCESSFUL RESULTS
    //-----------------------------------

    const usedReferenceBands =
        new Map();

    batchResult.successfulCalculations
        .forEach(result => {

            const annotationInfo =
                findAnnotationInfo(
                    annotations,
                    result.sourceText
                );

            if (!annotationInfo) {

                result.pdfFileName =
                    originalName;

                result.gridLocation =
                    "";

                result.gridAnchorSource =
                    "annotation-not-found";

                result.elementMatch =
                    "";
                result.fromRefLevel = null;
                result.toRefLevel = null;
                result.referenceLevelMatchType =
                    "annotation-not-found";
                result.referenceLevelConfidence = 0;

                return;
            }

            const pageNumber =
                getAnnotationPageNumber(
                    annotationInfo
                );

            result.pageNumber =
                pageNumber;

            result.x =
                annotationInfo.x;

            result.y =
                annotationInfo.y;

            result.pdfFileName =
                originalName;

            //-----------------------------------
            // FIND PAGE GRID MODEL
            //-----------------------------------

            const pageGridModel =
                getPageGridModel(
                    gridModel,
                    pageNumber
                );

            //-----------------------------------
            // FIND ELEMENT REFERENCE COORDINATE
            //-----------------------------------

            const elementAnchor =
                createElementAnchor({

                    referenceElement:
                        result.referenceElement,

                    textItems:
                        pdf.textItems,

                    pageNumber,

                    annotationInfo,

                    minimumScore:
                        50
                });

            //-----------------------------------
// LEADER DETECTION
//-----------------------------------

const leaderResult =
    detectLeaderTarget({

        annotationInfo,

        vectorSegments:
            pdf.vectorSegments,

        pageNumber
    });

//-----------------------------------
// MEMBER DETECTION
//-----------------------------------

const memberResult =
    detectMemberGeometry({

        leaderResult,

        vectorSegments:
            pdf.vectorSegments,

        pageNumber
    });

            //-----------------------------------
            // ASSIGN REFERENCE LEVEL BAND
            //-----------------------------------
            const pageReferenceModel =
                getReferencePageModel(
                    referenceLevelModel,
                    pageNumber
                );

            const expectedHeight =
                getExpectedVerticalSpan(
                    result
                );

            const allocationKey =
                getReferenceAllocationKey(
                    result,
                    pageNumber,
                    expectedHeight
                );

            if (
                allocationKey &&
                !usedReferenceBands.has(
                    allocationKey
                )
            ) {
                usedReferenceBands.set(
                    allocationKey,
                    new Set()
                );
            }

            const usedBandKeys =
                allocationKey
                    ? usedReferenceBands.get(
                        allocationKey
                    )
                    : new Set();

            const referenceLevelAssignment =
                assignReferenceLevelBand({
                    annotationInfo,
                    pageReferenceModel,
                    geometry: {
                        leaderTarget: leaderResult.leaderTarget,
                        leaderConfidence: leaderResult.confidence,
                        memberStart: memberResult.startPoint,
                        memberEnd: memberResult.endPoint,
                        memberConfidence: memberResult.confidence
                    },
                    expectedHeight,
                    usedBandKeys,
                    boundaryTolerance: 5,
                    heightTolerance: 0.12
                });

            if (
                allocationKey &&
                referenceLevelAssignment
                    .referenceLevelBandKey
            ) {
                usedBandKeys.add(
                    referenceLevelAssignment
                        .referenceLevelBandKey
                );
            }

            result.fromRefLevel =
                referenceLevelAssignment.fromRefLevel;
            result.toRefLevel =
                referenceLevelAssignment.toRefLevel;
            result.referenceLevelMatchType =
                referenceLevelAssignment.referenceLevelMatchType;
            result.referenceLevelConfidence =
                referenceLevelAssignment.referenceLevelConfidence;
            result.referenceLevelAnchorY =
                referenceLevelAssignment.referenceLevelAnchorY;
            result.referenceLevelExpectedHeight =
                expectedHeight;

            //-----------------------------------
            // ASSIGN GRID LOCATION
            //-----------------------------------

            const annotationOverrides =
                extractAnnotationOverrides(
                    result.sourceText
                );
            const manualGridLocation =
                annotationOverrides.gridLocation;

            // Explicit annotation RL overrides geometry/reference-band levels.
            // The same explicit RL is written to both RL and Ref RL columns.
            if (Number.isFinite(annotationOverrides.rl)) {
                result.fromRefLevel = annotationOverrides.rl;
                result.toRefLevel = annotationOverrides.rl;
                result.referenceLevelMatchType = "manual-annotation-rl";
                result.referenceLevelConfidence = 1;
            }

            // Final vertical levels used by Scope Master Upload.
            // RL / Ref RL is the element top level; bottom level is top minus height.
            const resolvedTopLevel = Number(result.toRefLevel ?? result.fromRefLevel);
            const resolvedVerticalSpan = getExpectedVerticalSpan(result);
            result.topLevel = Number.isFinite(resolvedTopLevel)
                ? resolvedTopLevel
                : null;
            result.bottomLevel = Number.isFinite(resolvedTopLevel) &&
                Number.isFinite(resolvedVerticalSpan)
                ? resolvedTopLevel - resolvedVerticalSpan
                : result.topLevel;

            console.log("ANNOTATION SOURCE TEXT:", JSON.stringify(result.sourceText));
            console.log("MANUAL GRID DETECTED:", manualGridLocation || "none");

            result.gridLocation =
                manualGridLocation ||
                (pageGridModel
                    ? locateGrid(
                        elementAnchor,
                        pageGridModel
                    )
                    : "");

            if (manualGridLocation) {
                result.gridAnchorSource =
                    "manual-annotation-grid";
            }

//-----------------------------------
// GEOMETRY DATA
//-----------------------------------

result.leaderDetected =
    leaderResult.found;

result.leaderConfidence =
    leaderResult.confidence || 0;

result.leaderTarget =
    leaderResult.leaderTarget || null;

result.memberDetected =
    memberResult.found;

result.memberConfidence =
    memberResult.confidence || 0;

result.memberStart =
    memberResult.startPoint || null;

result.memberEnd =
    memberResult.endPoint || null;

result.memberLength =
    memberResult.length || 0;

            if (!manualGridLocation) {
                result.gridAnchorSource =
                    elementAnchor.anchorSource;
            }

            result.elementMatch =
                elementAnchor
                    .elementLocation
                    ?.matchedText ||
                "";

            result.elementMatchConfidence =
                elementAnchor
                    .elementLocation
                    ?.confidence ||
                0;

            //-----------------------------------
            // TEMPORARY DIAGNOSTICS
            //-----------------------------------

            console.log(
                "================================"
            );

            console.log(
    "================================"
);

console.log(
    "REFERENCE:",
    result.referenceElement
);

console.log(
    "GRID:",
    result.gridLocation
);

console.log(
    "LEADER FOUND:",
    leaderResult.found
);

console.log(
    "LEADER CONFIDENCE:",
    leaderResult.confidence
);

console.log(
    "LEADER TARGET:",
    leaderResult.leaderTarget
);

console.log(
    "MEMBER FOUND:",
    memberResult.found
);

console.log(
    "MEMBER CONFIDENCE:",
    memberResult.confidence
);

console.log(
    "MEMBER START:",
    memberResult.startPoint
);

console.log(
    "MEMBER END:",
    memberResult.endPoint
);

console.log(
    "MEMBER LENGTH:",
    memberResult.length
);

console.log(
    "================================"
);

            console.log(
                "PAGE:",
                pageNumber
            );

            console.log(
                "GRID MODEL STATUS:",
                pageGridModel
                    ? pageGridModel.status
                    : "page-grid-not-found"
            );

            console.log(
                "GRID LOCATION:",
                result.gridLocation
            );

            console.log(
                "ANCHOR SOURCE:",
                result.gridAnchorSource
            );

            console.log(
                "MATCHED ELEMENT TEXT:",
                result.elementMatch
            );

            console.log(
                "ELEMENT MATCH CONFIDENCE:",
                result.elementMatchConfidence
            );

            console.log(
                "ANCHOR COORDINATES:",
                {
                    x:
                        elementAnchor.x,

                    y:
                        elementAnchor.y
                }
            );

            console.log(
                "================================"
            );
        });

    //-----------------------------------
    // STEP 7 - ENRICH REVIEW ITEMS
    //-----------------------------------

    batchResult.reviewItems
        .forEach(item => {

            const annotationInfo =
                findAnnotationInfo(
                    annotations,
                    item.sourceText
                );

            if (!annotationInfo) {

                item.pdfFileName =
                    originalName;

                item.gridLocation =
                    "";

                item.gridAnchorSource =
                    "annotation-not-found";

                item.elementMatch =
                    "";

                return;
            }

            const pageNumber =
                getAnnotationPageNumber(
                    annotationInfo
                );

            item.pageNumber =
                pageNumber;

            item.pdfFileName =
                originalName;

            const pageGridModel =
                getPageGridModel(
                    gridModel,
                    pageNumber
                );

            /*
             * Review items normally contain only:
             *
             * sourceText
             * status
             * reason
             *
             * They may not contain referenceElement.
             *
             * Therefore use element-reference location
             * only when referenceElement is available.
             */

            let reviewAnchor;

            if (item.referenceElement) {

                reviewAnchor =
                    createElementAnchor({

                        referenceElement:
                            item.referenceElement,

                        textItems:
                            pdf.textItems,

                        pageNumber,

                        annotationInfo,

                        minimumScore:
                            50
                    });

            } else {

                reviewAnchor =
                    createAnnotationFallbackAnchor(
                        annotationInfo
                    );
            }

            const annotationOverrides =
                extractAnnotationOverrides(
                    item.sourceText
                );
            const manualGridLocation =
                annotationOverrides.gridLocation;

            if (Number.isFinite(annotationOverrides.rl)) {
                item.fromRefLevel = annotationOverrides.rl;
                item.toRefLevel = annotationOverrides.rl;
                item.referenceLevelMatchType = "manual-annotation-rl";
                item.referenceLevelConfidence = 1;
            }

            item.gridLocation =
                manualGridLocation ||
                (pageGridModel
                    ? locateGrid(
                        reviewAnchor,
                        pageGridModel
                    )
                    : "");

            if (manualGridLocation) {
                item.gridAnchorSource =
                    "manual-annotation-grid";
            }

if (!manualGridLocation) {
    item.gridAnchorSource =
        reviewAnchor.anchorSource;
}

item.elementMatch =
    reviewAnchor
        .elementLocation
        ?.matchedText || "";

});

    //-----------------------------------
    // STEP 8 - GENERATE EXCEL
    //-----------------------------------

    const excelFile = generateExcel
        ? await generateWorkbook(
            batchResult,
            annotations,
            {
                ...uploadMetadata,
                approvedDrawingNumber: originalName,
                originalFileName: originalName
            }
        )
        : null;

    //-----------------------------------
    // STEP 9 - RETURN EVERYTHING
    //-----------------------------------

    return {

        pdfFileName:
            originalName,

        project:
            uploadMetadata.project ||
            "",

        building:
            uploadMetadata.building ||
            "",

        buildingShortName:
            uploadMetadata.buildingShortName ||
            "",

        pageCount:
            pdf.pageCount,

        annotationCount:
            annotations.length,
        referenceLevels,
        referenceLevelModel,

        gridModel,

        excelFile,

        annotations,

        batchResult
    };
}

async function runQuantityWorkflow(
    filePaths,
    originalNames,
    uploadMetadata = {}
) {
    const paths = Array.isArray(filePaths) ? filePaths : [filePaths];
    const names = Array.isArray(originalNames) ? originalNames : [originalNames];

    if (!paths.length || paths.some(filePath => !filePath)) {
        throw new Error("At least one valid PDF file is required.");
    }

    const combinedBatchResult = {
        successfulCalculations: [],
        reviewItems: [],
        summary: {}
    };
    const combinedAnnotations = [];
    const processedFiles = [];
    let totalPages = 0;

    for (let index = 0; index < paths.length; index += 1) {
        const originalName = names[index] || `drawing-${index + 1}.pdf`;
        const singleResult = await processSinglePdf(
            paths[index],
            originalName,
            uploadMetadata,
            false
        );

        combinedBatchResult.successfulCalculations.push(
            ...(singleResult.batchResult.successfulCalculations || [])
        );
        combinedBatchResult.reviewItems.push(
            ...(singleResult.batchResult.reviewItems || [])
        );
        combinedAnnotations.push(
            ...(singleResult.annotations || []).map(annotation => ({
                ...(typeof annotation === "object" ? annotation : { text: annotation }),
                pdfFileName: originalName
            }))
        );
        totalPages += Number(singleResult.pageCount || 0);
        processedFiles.push(originalName);
    }

    const successful = combinedBatchResult.successfulCalculations;
    const review = combinedBatchResult.reviewItems;
    combinedBatchResult.summary = {
        totalAnnotations: combinedAnnotations.length,
        successfulCount: successful.length,
        reviewCount: review.length,
        totalVolume: successful.reduce((sum, item) => sum + Number(item.volume || 0), 0),
        totalArea: successful.reduce((sum, item) => sum + Number(item.area || 0), 0),
        totalShutteringArea: successful.reduce((sum, item) => sum + Number(item.shutteringArea || 0), 0),
        shutteringCalculatedCount: successful.filter(item => item.shutteringStatus === "Calculated").length,
        shutteringReviewCount: successful.filter(item => item.shutteringStatus === "Review Required").length
    };

    const excelFile = await generateWorkbook(
        combinedBatchResult,
        combinedAnnotations,
        {
            ...uploadMetadata,
            approvedDrawingNumber: processedFiles.join(", "),
            originalFileName: processedFiles.join(", ")
        }
    );

    return {
        pdfFileName: processedFiles.length === 1 ? processedFiles[0] : `${processedFiles.length} PDFs`,
        pdfFileNames: processedFiles,
        processedFileCount: processedFiles.length,
        project: uploadMetadata.project || "",
        building: uploadMetadata.building || "",
        buildingShortName: uploadMetadata.buildingShortName || "",
        pageCount: totalPages,
        annotationCount: combinedAnnotations.length,
        excelFile,
        batchResult: combinedBatchResult
    };
}

module.exports = {
    runQuantityWorkflow,
    processSinglePdf
};