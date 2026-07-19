/**
 * Activation Lab page:
 * Upload genome JSON, edit CPPN connection activations, and preview changes live.
 */

const LabState = {
    genome: null,
    visualizer: null,
    renderer: null,
    previewCanvas: null,
    previewCtx: null,
    lineCanvas: null,
    lineCtx: null,
    lineStrokes: [],
    activeLineStroke: null,
    isDistanceDrawEnabled: true,
    brushWidth: 8,
    distanceFieldCache: null,
    distanceFieldDirty: true,
    originalGenomeSnapshot: null,
    selectedConnectionIndex: null,
    renderPending: false,
    exportInProgress: false,
    loadedGenomeName: 'No genome loaded'
};
const LAB_SEED_STORAGE_KEY = 'cppn-activation-seed-v1';
const LAB_ARCHIVE_DIR = 'archive';
const LAB_EXPRESSIONS_DIR = 'expressions';
const LAB_ARCHIVE_MANIFEST_PATH = `${LAB_ARCHIVE_DIR}/manifest.json`;
const LAB_WEIGHT_BOUNDS = { min: -8, max: 8 };
const LAB_DOWNLOAD_GIF_RESOLUTION = 512;
const LAB_GIF_EXPORT_WORKER_PATH = 'gif-export-worker.js';
const LAB_DOWNLOAD_RESOLUTION_OPTIONS = [64, 128, 512, 1024];
const LAB_DISTANCE_PREVIEW_RESOLUTION = 512;
const LAB_DISTANCE_REFERENCE_RESOLUTION = 512;
const LAB_DISTANCE_LINE_ALPHA_THRESHOLD = 8;
let LabProjectSaveRootHandle = null;

function getCurrentVersionDirectoryName() {
    const path = typeof window !== 'undefined' && window.location
        ? decodeURIComponent(window.location.pathname || '')
        : '';
    const match = /(?:^|\/)(legacy_v[\w.]+)(?:\/|$)/.exec(path);
    return match ? match[1] : '';
}

function getTargetSaveDirectorySegments(subdirectoryName) {
    const versionDirectory = getCurrentVersionDirectoryName();
    if (!versionDirectory) return [subdirectoryName];
    if (LabProjectSaveRootHandle && LabProjectSaveRootHandle.name === versionDirectory) {
        return [subdirectoryName];
    }
    return [versionDirectory, subdirectoryName];
}

async function getNestedDirectoryHandle(rootHandle, segments) {
    let directoryHandle = rootHandle;
    for (const segment of segments) {
        directoryHandle = await directoryHandle.getDirectoryHandle(segment, { create: true });
    }
    return directoryHandle;
}

function downloadBlobFallback(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');

    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();

    setTimeout(() => {
        URL.revokeObjectURL(url);
    }, 0);
}

async function saveBlobToVersionSubdirectory(blob, fileName, subdirectoryName) {
    if (typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function') {
        try {
            if (!LabProjectSaveRootHandle) {
                LabProjectSaveRootHandle = await window.showDirectoryPicker({
                    id: 'gifbreeder-save-root',
                    mode: 'readwrite'
                });
            }

            const targetDirectory = await getNestedDirectoryHandle(
                LabProjectSaveRootHandle,
                getTargetSaveDirectorySegments(subdirectoryName)
            );
            const fileHandle = await targetDirectory.getFileHandle(fileName, { create: true });
            const writable = await fileHandle.createWritable();
            await writable.write(blob);
            await writable.close();
            return true;
        } catch (error) {
            if (error && error.name === 'AbortError') return false;
            console.warn('Falling back to browser download:', error);
        }
    }

    downloadBlobFallback(blob, fileName);
    return false;
}

function getOutputColorModeManager() {
    return window.CPPN && window.CPPN.OutputColorModeManager
        ? window.CPPN.OutputColorModeManager
        : null;
}

function syncOutputModeUI() {
    const manager = getOutputColorModeManager();
    const mode = manager ? manager.getMode() : 'hsv';

    document.querySelectorAll('button[data-output-mode]').forEach((button) => {
        button.classList.toggle('is-active', button.dataset.outputMode === mode);
    });
}

function initActivationLab() {
    const networkSvg = document.getElementById('editor-network-svg');
    const previewCanvas = document.getElementById('preview-canvas');
    const lineCanvas = document.getElementById('distance-line-canvas');
    if (!networkSvg || !previewCanvas) return;

    enforceLabWeightBounds();
    LabState.previewCanvas = previewCanvas;
    LabState.previewCtx = previewCanvas.getContext('2d', { willReadFrequently: true });
    LabState.lineCanvas = lineCanvas;
    LabState.lineCtx = lineCanvas ? lineCanvas.getContext('2d') : null;

    LabState.visualizer = new CPPN.NetworkVisualizer(networkSvg, {
        interactive: true,
        onConnectionSelected: handleConnectionSelection,
        onConnectionWeightChanged: handleConnectionWeightChange
    });
    LabState.renderer = new CPPN.CPPNRenderer();

    setupActivationLabEvents();
    syncDistanceDrawingCanvasSize();
    redrawDistanceLines();
    const outputModeManager = getOutputColorModeManager();
    if (outputModeManager) {
        outputModeManager.setMode('hsv', { reason: 'startup' });
    }
    syncOutputModeUI();
    setLabActionsEnabled(false);
    if (!loadSeedGenomeFromSession()) {
        randomizeNetwork();
    }
}

function setupActivationLabEvents() {
    document.getElementById('genome-upload-input').addEventListener('change', handleGenomeUpload);
    document.getElementById('randomize-network-btn').addEventListener('click', randomizeNetwork);
    document.getElementById('reset-connection-btn').addEventListener('click', resetSelectedConnectionToOriginal);
    document.getElementById('network-zoom-in-btn').addEventListener('click', () => LabState.visualizer.zoomIn());
    document.getElementById('network-zoom-out-btn').addEventListener('click', () => LabState.visualizer.zoomOut());
    document.getElementById('network-reset-view-btn').addEventListener('click', () => LabState.visualizer.resetView());
    document.getElementById('save-lab-genome-btn').addEventListener('click', downloadLabGenomeJson);
    document.getElementById('download-preview-btn').addEventListener('click', toggleDownloadResolutionMenu);
    document.getElementById('download-resolution-menu').addEventListener('click', handleDownloadResolutionMenuClick);
    document.getElementById('connection-picker').addEventListener('click', handleConnectionPickerClick);
    document.querySelector('.lab-controls').addEventListener('click', handleLabOutputModeButtonClick);
    setupDistanceDrawingEvents();
    window.addEventListener('cppn-output-mode-change', handleLabOutputModeChange);

    document.querySelector('.connection-buttons').addEventListener('click', (event) => {
        const button = event.target.closest('button[data-delta]');
        if (!button) return;

        const delta = Number.parseFloat(button.dataset.delta);
        if (!Number.isFinite(delta)) return;
        nudgeSelectedConnection(delta);
    });

    document.getElementById('connection-value-input').addEventListener('input', (event) => {
        const nextValue = Number.parseFloat(event.target.value);
        if (!Number.isFinite(nextValue)) return;
        setSelectedConnectionValue(nextValue);
    });

    document.getElementById('connection-value-slider').addEventListener('input', (event) => {
        const nextValue = Number.parseFloat(event.target.value);
        if (!Number.isFinite(nextValue)) return;
        setSelectedConnectionValue(nextValue);
    });

    window.addEventListener('keydown', (event) => {
        if (event.key === '[') {
            nudgeSelectedConnection(-0.05);
        } else if (event.key === ']') {
            nudgeSelectedConnection(0.05);
        }
    });

    window.addEventListener('resize', () => {
        if (!LabState.genome) return;
        renderNetwork({ preserveView: true, preserveSelection: true });
        syncDistanceDrawingCanvasSize();
        redrawDistanceLines();
        queuePreviewRender();
    });

    document.addEventListener('click', (event) => {
        const menuRoot = event.target instanceof Element ? event.target.closest('.download-menu') : null;
        if (!menuRoot) closeDownloadResolutionMenu();
    });

    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') closeDownloadResolutionMenu();
    });
}

function setupDistanceDrawingEvents() {
    const lineCanvas = LabState.lineCanvas;
    if (!lineCanvas) return;

    const toggleButton = document.getElementById('distance-draw-toggle-btn');
    const clearButton = document.getElementById('distance-clear-btn');
    const brushSlider = document.getElementById('distance-brush-slider');

    if (toggleButton) {
        toggleButton.addEventListener('click', () => {
            LabState.isDistanceDrawEnabled = !LabState.isDistanceDrawEnabled;
            toggleButton.classList.toggle('is-active', LabState.isDistanceDrawEnabled);
            lineCanvas.style.pointerEvents = LabState.isDistanceDrawEnabled ? 'auto' : 'none';
        });
    }

    if (clearButton) {
        clearButton.addEventListener('click', () => {
            LabState.lineStrokes = [];
            LabState.activeLineStroke = null;
            markDistanceFieldDirty();
            redrawDistanceLines();
            runDistanceFieldUpdate();
        });
    }

    if (brushSlider) {
        brushSlider.addEventListener('input', (event) => {
            const nextWidth = Number.parseFloat(event.target.value);
            if (Number.isFinite(nextWidth)) {
                LabState.brushWidth = Math.max(1, nextWidth);
            }
        });
    }

    lineCanvas.addEventListener('pointerdown', handleDistancePointerDown);
    lineCanvas.addEventListener('pointermove', handleDistancePointerMove);
    lineCanvas.addEventListener('pointerup', handleDistancePointerUp);
    lineCanvas.addEventListener('pointercancel', handleDistancePointerUp);
    lineCanvas.addEventListener('lostpointercapture', handleDistancePointerUp);
}

function getDistanceCanvasPoint(event) {
    const canvas = LabState.lineCanvas;
    if (!canvas) return null;

    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;

    return {
        x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
        y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height))
    };
}

function handleDistancePointerDown(event) {
    if (!LabState.isDistanceDrawEnabled) return;
    const canvas = LabState.lineCanvas;
    const point = getDistanceCanvasPoint(event);
    if (!canvas || !point) return;

    event.preventDefault();
    try {
        canvas.setPointerCapture(event.pointerId);
    } catch (error) {
        // Synthetic pointer events in headless tests may not be capturable.
    }
    LabState.activeLineStroke = {
        width: LabState.brushWidth,
        points: [point]
    };
    LabState.lineStrokes.push(LabState.activeLineStroke);
    redrawDistanceLines();
}

function handleDistancePointerMove(event) {
    if (!LabState.activeLineStroke) return;
    const point = getDistanceCanvasPoint(event);
    if (!point) return;

    event.preventDefault();
    const points = LabState.activeLineStroke.points;
    const previous = points[points.length - 1];
    const dx = point.x - previous.x;
    const dy = point.y - previous.y;
    if ((dx * dx + dy * dy) < 0.000002) return;

    points.push(point);
    redrawDistanceLines();
}

function handleDistancePointerUp(event) {
    if (!LabState.activeLineStroke) return;
    if (event && typeof event.preventDefault === 'function') event.preventDefault();

    const stroke = LabState.activeLineStroke;
    if (stroke.points.length === 1) {
        const point = stroke.points[0];
        stroke.points.push({ x: point.x + 0.0001, y: point.y + 0.0001 });
    }

    LabState.activeLineStroke = null;
    markDistanceFieldDirty();
    redrawDistanceLines();
    runDistanceFieldUpdate();
}

function syncDistanceDrawingCanvasSize() {
    const canvas = LabState.lineCanvas;
    if (!canvas) return;

    if (canvas.width !== LAB_DISTANCE_PREVIEW_RESOLUTION || canvas.height !== LAB_DISTANCE_PREVIEW_RESOLUTION) {
        canvas.width = LAB_DISTANCE_PREVIEW_RESOLUTION;
        canvas.height = LAB_DISTANCE_PREVIEW_RESOLUTION;
    }
}

function drawDistanceStrokesToContext(ctx, width, height, options = {}) {
    if (!ctx) return;

    const strokeStyle = options.strokeStyle || '#000';
    ctx.save();
    ctx.clearRect(0, 0, width, height);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = strokeStyle;

    for (const stroke of LabState.lineStrokes) {
        if (!stroke || !Array.isArray(stroke.points) || stroke.points.length === 0) continue;

        ctx.beginPath();
        stroke.points.forEach((point, index) => {
            const x = point.x * width;
            const y = point.y * height;
            if (index === 0) {
                ctx.moveTo(x, y);
            } else {
                ctx.lineTo(x, y);
            }
        });

        ctx.lineWidth = Math.max(
            1,
            (Number.isFinite(stroke.width) ? stroke.width : LabState.brushWidth)
                * (width / LAB_DISTANCE_REFERENCE_RESOLUTION)
        );
        ctx.stroke();
    }

    ctx.restore();
}

function redrawDistanceLines() {
    syncDistanceDrawingCanvasSize();
    // White strokes + CSS mix-blend-mode: difference on the canvas invert
    // whatever pattern is underneath, keeping lines visible on any background.
    drawDistanceStrokesToContext(
        LabState.lineCtx,
        LAB_DISTANCE_PREVIEW_RESOLUTION,
        LAB_DISTANCE_PREVIEW_RESOLUTION,
        { strokeStyle: '#fff' }
    );
}

function markDistanceFieldDirty() {
    LabState.distanceFieldDirty = true;
    LabState.distanceFieldCache = null;
}

function getDistanceFieldForResolution(resolution) {
    if (!LabState.lineStrokes.length) return null;

    const size = Math.max(1, Math.floor(resolution));
    if (
        LabState.distanceFieldCache
        && !LabState.distanceFieldDirty
        && LabState.distanceFieldCache.width === size
        && LabState.distanceFieldCache.height === size
    ) {
        return LabState.distanceFieldCache;
    }

    const field = buildDistanceFieldFromLines(size, size);
    LabState.distanceFieldCache = field;
    LabState.distanceFieldDirty = false;
    return field;
}

function buildDistanceFieldFromLines(width, height) {
    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = width;
    maskCanvas.height = height;
    const maskCtx = maskCanvas.getContext('2d', { willReadFrequently: true });
    if (!maskCtx) return null;

    drawDistanceStrokesToContext(maskCtx, width, height);
    const alphaData = maskCtx.getImageData(0, 0, width, height).data;
    const pixelCount = width * height;
    const mask = new Uint8Array(pixelCount);

    for (let pixelIndex = 0; pixelIndex < pixelCount; pixelIndex++) {
        mask[pixelIndex] = alphaData[pixelIndex * 4 + 3] > LAB_DISTANCE_LINE_ALPHA_THRESHOLD ? 1 : 0;
    }

    // Walls = drawn strokes + image border. The "center" of each walled-off
    // region is a connected ridge: clearance peaks anchored together by
    // topology-preserving thinning. d = geodesic distance from that ridge,
    // so walls truly divide the pattern even when strokes only partially
    // cross the image.
    const clearance = computeWallClearanceField(mask, width, height);
    const centers = extractConnectedCenterRidge(clearance, mask, width, height);
    const centerDistances = new Float64Array(pixelCount).fill(Infinity);
    let centerCount = 0;

    for (let index = 0; index < pixelCount; index++) {
        if (centers[index]) {
            centerDistances[index] = 0;
            centerCount++;
        }
    }

    const values = new Float32Array(pixelCount);
    if (centerCount > 0) {
        runGridDijkstra(centerDistances, mask, width, height, true);
        for (let index = 0; index < pixelCount; index++) {
            values[index] = Number.isFinite(centerDistances[index])
                ? centerDistances[index] / width
                : 0;
        }
    }

    return {
        width,
        height,
        values,
        mask
    };
}

function computeWallClearanceField(mask, width, height) {
    const clearance = new Float64Array(width * height).fill(Infinity);

    for (let index = 0; index < clearance.length; index++) {
        if (mask[index]) {
            clearance[index] = 0;
            continue;
        }
        const px = index % width;
        const py = (index / width) | 0;
        if (px === 0 || py === 0 || px === width - 1 || py === height - 1) {
            clearance[index] = 0.5;
        }
    }

    runGridDijkstra(clearance, mask, width, height, false);
    return clearance;
}

function isClearancePeak(clearance, mask, width, height, index) {
    const epsilon = 1e-4;
    const px = index % width;
    const py = (index / width) | 0;
    const value = clearance[index];

    for (let dy = -1; dy <= 1; dy++) {
        const ny = py + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = px + dx;
            if (nx < 0 || nx >= width) continue;
            if (clearance[ny * width + nx] > value + epsilon) return false;
        }
    }

    return true;
}

function isSimplePoint(remaining, width, height, index) {
    const px = index % width;
    const py = (index / width) | 0;
    const at = (dx, dy) => {
        const nx = px + dx;
        const ny = py + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) return 0;
        return remaining[ny * width + nx] ? 1 : 0;
    };
    // ring order: E, NE, N, NW, W, SW, S, SE
    const ring = [
        at(1, 0), at(1, -1), at(0, -1), at(-1, -1),
        at(-1, 0), at(-1, 1), at(0, 1), at(1, 1)
    ];

    // Yokoi connectivity number for (8,4): removal keeps topology iff C === 1
    let connectivity = 0;
    for (const k of [0, 2, 4, 6]) {
        const a = 1 - ring[k];
        const b = 1 - ring[(k + 1) % 8];
        const c = 1 - ring[(k + 2) % 8];
        connectivity += a - a * b * c;
    }
    return connectivity === 1;
}

// Thin the free space down to a connected center ridge: clearance peaks are
// anchors, everything else is eroded (lowest clearance first) unless removal
// would break connectivity. Result: one continuous center per walled-off region.
function extractConnectedCenterRidge(clearance, mask, width, height) {
    const pixelCount = width * height;
    const remaining = new Uint8Array(pixelCount);
    const anchor = new Uint8Array(pixelCount);

    for (let index = 0; index < pixelCount; index++) {
        if (mask[index]) continue;
        remaining[index] = 1;
        if (isClearancePeak(clearance, mask, width, height, index)) {
            anchor[index] = 1;
        }
    }

    const heapIndices = [];
    const heapValues = [];

    const heapPush = (index, value) => {
        let i = heapIndices.length;
        heapIndices.push(index);
        heapValues.push(value);
        while (i > 0) {
            const parent = (i - 1) >> 1;
            if (heapValues[parent] <= heapValues[i]) break;
            [heapValues[parent], heapValues[i]] = [heapValues[i], heapValues[parent]];
            [heapIndices[parent], heapIndices[i]] = [heapIndices[i], heapIndices[parent]];
            i = parent;
        }
    };

    const heapPop = () => {
        const topIndex = heapIndices[0];
        const lastIndex = heapIndices.pop();
        const lastValue = heapValues.pop();
        if (heapIndices.length) {
            heapIndices[0] = lastIndex;
            heapValues[0] = lastValue;
            let i = 0;
            for (;;) {
                const left = 2 * i + 1;
                const right = left + 1;
                let smallest = i;
                if (left < heapValues.length && heapValues[left] < heapValues[smallest]) smallest = left;
                if (right < heapValues.length && heapValues[right] < heapValues[smallest]) smallest = right;
                if (smallest === i) break;
                [heapValues[smallest], heapValues[i]] = [heapValues[i], heapValues[smallest]];
                [heapIndices[smallest], heapIndices[i]] = [heapIndices[i], heapIndices[smallest]];
                i = smallest;
            }
        }
        return topIndex;
    };

    for (let index = 0; index < pixelCount; index++) {
        if (remaining[index] && !anchor[index]) heapPush(index, clearance[index]);
    }

    while (heapIndices.length) {
        const index = heapPop();
        if (!remaining[index] || anchor[index]) continue;
        if (!isSimplePoint(remaining, width, height, index)) continue;

        remaining[index] = 0;

        const px = index % width;
        const py = (index / width) | 0;
        for (let dy = -1; dy <= 1; dy++) {
            const ny = py + dy;
            if (ny < 0 || ny >= height) continue;
            for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue;
                const nx = px + dx;
                if (nx < 0 || nx >= width) continue;
                const neighborIndex = ny * width + nx;
                if (remaining[neighborIndex] && !anchor[neighborIndex]) {
                    heapPush(neighborIndex, clearance[neighborIndex]);
                }
            }
        }
    }

    return remaining;
}

function runGridDijkstra(distances, mask, width, height, wallsBlock) {
    const heapIndices = [];
    const heapValues = [];

    const heapPush = (index, value) => {
        let i = heapIndices.length;
        heapIndices.push(index);
        heapValues.push(value);
        while (i > 0) {
            const parent = (i - 1) >> 1;
            if (heapValues[parent] <= heapValues[i]) break;
            [heapValues[parent], heapValues[i]] = [heapValues[i], heapValues[parent]];
            [heapIndices[parent], heapIndices[i]] = [heapIndices[i], heapIndices[parent]];
            i = parent;
        }
    };

    const heapPop = () => {
        const topIndex = heapIndices[0];
        const topValue = heapValues[0];
        const lastIndex = heapIndices.pop();
        const lastValue = heapValues.pop();
        if (heapIndices.length) {
            heapIndices[0] = lastIndex;
            heapValues[0] = lastValue;
            let i = 0;
            for (;;) {
                const left = 2 * i + 1;
                const right = left + 1;
                let smallest = i;
                if (left < heapValues.length && heapValues[left] < heapValues[smallest]) smallest = left;
                if (right < heapValues.length && heapValues[right] < heapValues[smallest]) smallest = right;
                if (smallest === i) break;
                [heapValues[smallest], heapValues[i]] = [heapValues[i], heapValues[smallest]];
                [heapIndices[smallest], heapIndices[i]] = [heapIndices[i], heapIndices[smallest]];
                i = smallest;
            }
        }
        return { index: topIndex, value: topValue };
    };

    for (let index = 0; index < distances.length; index++) {
        if (Number.isFinite(distances[index])) heapPush(index, distances[index]);
    }

    while (heapIndices.length) {
        const { index, value } = heapPop();
        if (value > distances[index] + 1e-9) continue;

        const px = index % width;
        const py = (index / width) | 0;

        for (let dy = -1; dy <= 1; dy++) {
            const ny = py + dy;
            if (ny < 0 || ny >= height) continue;
            for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue;
                const nx = px + dx;
                if (nx < 0 || nx >= width) continue;

                const neighborIndex = ny * width + nx;
                if (wallsBlock && mask[neighborIndex]) continue;
                if (dx !== 0 && dy !== 0) {
                    // no cutting through diagonal wall corners
                    if (wallsBlock && mask[py * width + nx] && mask[ny * width + px]) continue;
                }

                const stepCost = (dx !== 0 && dy !== 0) ? Math.SQRT2 : 1;
                const nextValue = value + stepCost;
                if (nextValue < distances[neighborIndex] - 1e-9) {
                    distances[neighborIndex] = nextValue;
                    heapPush(neighborIndex, nextValue);
                }
            }
        }
    }
}

function handleLabOutputModeButtonClick(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const button = target.closest('button[data-output-mode]');
    if (!button) return;

    const manager = getOutputColorModeManager();
    if (!manager) return;

    manager.setMode(button.dataset.outputMode, { reason: 'display' });
}

function handleLabOutputModeChange() {
    syncOutputModeUI();
    if (!LabState.genome) return;
    renderNetwork({ preserveView: true, preserveSelection: true });
    queuePreviewRender();
}

async function randomizeNetwork() {
    const randomizeButton = document.getElementById('randomize-network-btn');
    if (randomizeButton) randomizeButton.disabled = true;

    try {
        const genome = NEAT.Genome.createRandomizedInitial(NEAT.CONFIG.initialHiddenNodesMax);
        genome.id = Math.random().toString(36).substr(2, 9);
        genome.setAsInitial(1);
        applyLoadedGenome(genome, `Random genome ${genome.id}`);
    } catch (error) {
        const message = error instanceof Error ? error.message : 'unknown randomization error';
        setPreviewStatus(`Could not create a fresh random genome: ${message}`);
    } finally {
        if (randomizeButton) randomizeButton.disabled = false;
    }
}

function applyLoadedGenome(genome, label) {
    LabState.genome = genome;
    LabState.loadedGenomeName = label || `Genome ${genome.id}`;
    LabState.originalGenomeSnapshot = serializeGenomeForLab(genome);
    renderNetwork();
    clearConnectionEditor();
    setLabActionsEnabled(true);
    refreshPreviewStatus();
    queuePreviewRender();
}

function setLabActionsEnabled(hasGenome) {
    const enabled = Boolean(hasGenome);
    document.getElementById('save-lab-genome-btn').disabled = !enabled;
    const downloadButton = document.getElementById('download-preview-btn');
    downloadButton.disabled = !enabled || LabState.exportInProgress;
    document.querySelectorAll('button[data-download-resolution]').forEach((button) => {
        button.disabled = !enabled || LabState.exportInProgress;
    });
    if (!enabled) closeDownloadResolutionMenu();
    if (!enabled) {
        document.getElementById('reset-connection-btn').disabled = true;
    }
}

function toggleDownloadResolutionMenu(event) {
    if (event) event.preventDefault();
    const trigger = document.getElementById('download-preview-btn');
    if (!trigger || trigger.disabled || LabState.exportInProgress || !LabState.genome) return;

    const menu = document.getElementById('download-resolution-menu');
    if (!menu) return;
    const shouldOpen = menu.classList.contains('hidden');
    setDownloadResolutionMenuOpen(shouldOpen);
}

function setDownloadResolutionMenuOpen(isOpen) {
    const menu = document.getElementById('download-resolution-menu');
    const trigger = document.getElementById('download-preview-btn');
    if (!menu || !trigger) return;

    menu.classList.toggle('hidden', !isOpen);
    trigger.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
}

function closeDownloadResolutionMenu() {
    setDownloadResolutionMenuOpen(false);
}

function handleDownloadResolutionMenuClick(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const optionButton = target.closest('button[data-download-resolution]');
    if (!optionButton) return;
    event.preventDefault();

    const resolution = Number.parseInt(optionButton.dataset.downloadResolution || '', 10);
    if (!LAB_DOWNLOAD_RESOLUTION_OPTIONS.includes(resolution)) return;

    closeDownloadResolutionMenu();
    downloadPreviewImage(resolution);
}

function serializeGenomeForLab(genome) {
    if (!genome) return null;
    return {
        id: genome.id,
        historyId: genome.historyId,
        generation: genome.generation,
        parentHistoryIds: Array.isArray(genome.parentHistoryIds) ? [...genome.parentHistoryIds] : [],
        nextNodeId: genome.nextNodeId,
        nodes: genome.serializeNodes(),
        connections: genome.serializeConnections()
    };
}

function resetSelectedConnectionToOriginal() {
    if (!LabState.genome || !LabState.originalGenomeSnapshot || !LabState.visualizer) return;

    const selectedIndex = LabState.visualizer.selectedConnectionIndex;
    if (!Number.isInteger(selectedIndex)) return;

    const originalConnections = Array.isArray(LabState.originalGenomeSnapshot.connections)
        ? LabState.originalGenomeSnapshot.connections
        : [];
    const originalConn = originalConnections[selectedIndex];
    if (!originalConn || !Number.isFinite(originalConn.weight)) return;

    const conn = LabState.visualizer.setConnectionWeight(selectedIndex, originalConn.weight);
    if (!conn) return;

    populateConnectionEditor(conn, selectedIndex);
    queuePreviewRender();
}

function updateResetConnectionButtonState(selectedIndex) {
    const resetButton = document.getElementById('reset-connection-btn');
    if (!resetButton) return;

    if (!Number.isInteger(selectedIndex)) {
        resetButton.disabled = true;
        return;
    }

    const originalConnections = LabState.originalGenomeSnapshot && Array.isArray(LabState.originalGenomeSnapshot.connections)
        ? LabState.originalGenomeSnapshot.connections
        : [];
    const originalConn = originalConnections[selectedIndex];
    resetButton.disabled = !(originalConn && Number.isFinite(originalConn.weight));
}

async function getArchiveGenomeFiles() {
    const fromManifest = await loadArchiveManifestFiles();
    if (fromManifest.length > 0) return fromManifest;
    return loadArchiveFilesFromDirectoryListing();
}

async function loadArchiveManifestFiles() {
    try {
        const response = await fetch(LAB_ARCHIVE_MANIFEST_PATH, { cache: 'no-store' });
        if (!response.ok) return [];

        const manifest = await response.json();
        if (!manifest || !Array.isArray(manifest.files)) return [];

        const files = manifest.files
            .map((name) => normalizeArchivePath(name))
            .filter((path) => isGenomeArchivePath(path));

        return Array.from(new Set(files));
    } catch (error) {
        return [];
    }
}

async function loadArchiveFilesFromDirectoryListing() {
    try {
        const response = await fetch(`${LAB_ARCHIVE_DIR}/`, { cache: 'no-store' });
        if (!response.ok) return [];

        const html = await response.text();
        const matches = html.matchAll(/href="([^"]+\.json)"/gi);
        const files = [];

        for (const match of matches) {
            const href = match[1];
            if (!href) continue;

            let resolvedPath = href;
            try {
                const url = new URL(href, window.location.href);
                resolvedPath = url.pathname.startsWith('/') ? url.pathname.slice(1) : url.pathname;
            } catch (error) {
                resolvedPath = href;
            }

            const normalized = normalizeArchivePath(resolvedPath);
            if (isGenomeArchivePath(normalized)) files.push(normalized);
        }

        return Array.from(new Set(files));
    } catch (error) {
        return [];
    }
}

function normalizeArchivePath(path) {
    if (typeof path !== 'string') return null;
    const trimmed = path.trim();
    if (!trimmed) return null;
    if (/^https?:\/\//i.test(trimmed)) return trimmed;

    const withoutLeadingDot = trimmed.startsWith('./') ? trimmed.slice(2) : trimmed;
    if (withoutLeadingDot.startsWith(`${LAB_ARCHIVE_DIR}/`)) {
        return withoutLeadingDot;
    }

    return `${LAB_ARCHIVE_DIR}/${withoutLeadingDot}`;
}

function toFetchUrl(path) {
    if (typeof path !== 'string') return path;
    if (/^https?:\/\//i.test(path)) return path;
    return encodeURI(path);
}

function isGenomeArchivePath(path) {
    if (typeof path !== 'string') return false;
    const lowered = path.toLowerCase();
    if (!lowered.endsWith('.json')) return false;
    return !lowered.endsWith('/manifest.json') && lowered !== 'manifest.json';
}

function loadSeedGenomeFromSession() {
    try {
        const raw = sessionStorage.getItem(LAB_SEED_STORAGE_KEY);
        if (!raw) return false;

        const parsed = JSON.parse(raw);
        if (!parsed || !parsed.genome) return false;
        if (window.NEAT && typeof window.NEAT.resetInnovationState === 'function') {
            window.NEAT.resetInnovationState();
        }
        if (parsed.innovationState
            && window.NEAT
            && typeof window.NEAT.importInnovationState === 'function') {
            window.NEAT.importInnovationState(parsed.innovationState);
        }

        const genome = NEAT.Genome.deserialize(parsed.genome);
        const label = typeof parsed.label === 'string'
            ? parsed.label
            : `Genome ${genome.id}`;
        applyLoadedGenome(genome, label);
        return true;
    } catch (error) {
        return false;
    }
}

function renderNetwork(options = {}) {
    if (!LabState.genome || !LabState.visualizer) return;

    LabState.visualizer.visualize(LabState.genome, options);
    const selectedIndex = LabState.visualizer.selectedConnectionIndex;
    LabState.selectedConnectionIndex = selectedIndex;
    renderConnectionPicker();
    if (selectedIndex === null) {
        clearConnectionEditor();
        return;
    }

    const conn = LabState.genome.connections[selectedIndex];
    if (!conn) {
        clearConnectionEditor();
        return;
    }

    populateConnectionEditor(conn, selectedIndex);
}

function handleConnectionSelection(conn, connectionIndex) {
    LabState.selectedConnectionIndex = connectionIndex;

    if (!conn || connectionIndex === null) {
        clearConnectionEditor();
        return;
    }

    populateConnectionEditor(conn, connectionIndex);
}

function handleConnectionWeightChange(conn, connectionIndex) {
    if (connectionIndex !== LabState.selectedConnectionIndex || !conn) return;
    populateConnectionEditor(conn, connectionIndex);
}

function populateConnectionEditor(conn, connectionIndex) {
    LabState.selectedConnectionIndex = connectionIndex;
    const placeholder = document.getElementById('connection-placeholder');
    const controls = document.getElementById('connection-controls');
    const nameEl = document.getElementById('connection-name');
    const valueInput = document.getElementById('connection-value-input');
    const valueSlider = document.getElementById('connection-value-slider');
    const bounds = getWeightBounds();

    const fromNode = LabState.genome.nodes.get(conn.fromId);
    const toNode = LabState.genome.nodes.get(conn.toId);
    const fromLabel = formatNodeLabel(fromNode);
    const toLabel = formatNodeLabel(toNode);

    placeholder.classList.add('hidden');
    controls.classList.remove('hidden');
    nameEl.textContent = `${fromLabel} -> ${toLabel} (#${connectionIndex})`;

    valueInput.min = String(bounds.min);
    valueInput.max = String(bounds.max);
    valueInput.value = conn.weight.toFixed(3);
    valueSlider.min = String(bounds.min);
    valueSlider.max = String(bounds.max);
    valueSlider.value = String(conn.weight);
    updateResetConnectionButtonState(connectionIndex);
    updateConnectionPickerSelection();
}

function clearConnectionEditor() {
    LabState.selectedConnectionIndex = null;
    document.getElementById('connection-placeholder').classList.remove('hidden');
    document.getElementById('connection-controls').classList.add('hidden');
    updateResetConnectionButtonState(null);
    updateConnectionPickerSelection();
}

function formatNodeLabel(node) {
    if (!node) return 'unknown';
    if (window.CPPN && typeof window.CPPN.getDisplayNodeLabel === 'function') {
        const displayLabel = window.CPPN.getDisplayNodeLabel(node);
        if (displayLabel) return displayLabel;
    }
    if (node.label) return node.label;
    return `${node.type}-${node.id}`;
}

function getWeightBounds() {
    return { ...LAB_WEIGHT_BOUNDS };
}

function enforceLabWeightBounds() {
    if (!window.NEAT || !window.NEAT.CONFIG) return;
    window.NEAT.CONFIG.weightMin = LAB_WEIGHT_BOUNDS.min;
    window.NEAT.CONFIG.weightMax = LAB_WEIGHT_BOUNDS.max;
}

function nudgeSelectedConnection(delta) {
    const conn = LabState.visualizer.nudgeSelectedConnection(delta);
    if (!conn) return;

    const selectedIndex = LabState.visualizer.selectedConnectionIndex;
    if (selectedIndex !== null) {
        populateConnectionEditor(conn, selectedIndex);
    }

    queuePreviewRender();
}

function setSelectedConnectionValue(nextValue) {
    const selectedIndex = LabState.visualizer.selectedConnectionIndex;
    if (selectedIndex === null) return;

    const conn = LabState.visualizer.setConnectionWeight(selectedIndex, nextValue);
    if (!conn) return;

    populateConnectionEditor(conn, selectedIndex);
    queuePreviewRender();
}

function handleGenomeUpload(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
        try {
            const raw = typeof reader.result === 'string' ? reader.result : '';
            const parsed = JSON.parse(raw);
            if (window.NEAT && typeof window.NEAT.resetInnovationState === 'function') {
                window.NEAT.resetInnovationState();
            }
            const loadResult = parseGenomePayload(parsed);

            applyLoadedGenome(loadResult.genome, loadResult.label || file.name);
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Invalid JSON';
            setPreviewStatus(`Could not load genome JSON: ${message}`);
        }
    };

    reader.onerror = () => {
        setPreviewStatus('Could not read that JSON file.');
    };

    reader.readAsText(file);
    event.target.value = '';
}

function parseGenomePayload(payload) {
    if (!payload || typeof payload !== 'object') {
        throw new Error('missing genome payload');
    }

    if (payload.population && typeof payload.population === 'object') {
        return parseGenomePayload(payload.population);
    }

    if (payload.innovationState
        && window.NEAT
        && typeof window.NEAT.importInnovationState === 'function') {
        window.NEAT.importInnovationState(payload.innovationState);
    }

    if (Array.isArray(payload.genomes) && payload.genomes.length > 0) {
        const first = payload.genomes[0] && payload.genomes[0].genome
            ? { ...payload.genomes[0].genome }
            : { ...payload.genomes[0] };
        if (payload.lineageRecords && typeof payload.lineageRecords === 'object') {
            first.lineageRecords = payload.lineageRecords;
        }
        return {
            genome: NEAT.Genome.deserialize(first),
            label: 'Genome 1 from genomes[]'
        };
    }

    if (payload.genome && typeof payload.genome === 'object') {
        const serialized = { ...payload.genome };
        if (payload.lineage && payload.lineage.records && typeof payload.lineage.records === 'object') {
            serialized.lineageRecords = payload.lineage.records;
        }
        if (payload.lineageRecords && typeof payload.lineageRecords === 'object') {
            serialized.lineageRecords = payload.lineageRecords;
        }

        const genome = NEAT.Genome.deserialize(serialized);
        return {
            genome,
            label: payload.genome.id ? `Genome ${payload.genome.id}` : 'Loaded genome'
        };
    }

    if (Array.isArray(payload.nodes) && Array.isArray(payload.connections)) {
        const serialized = { ...payload };
        if (payload.lineageRecords && typeof payload.lineageRecords === 'object') {
            serialized.lineageRecords = payload.lineageRecords;
        }
        return {
            genome: NEAT.Genome.deserialize(serialized),
            label: payload.id ? `Genome ${payload.id}` : 'Loaded genome'
        };
    }

    throw new Error('no genome found (expected genome.nodes + genome.connections)');
}

function queuePreviewRender() {
    if (!LabState.genome) return;
    if (LabState.renderPending) return;

    LabState.renderPending = true;
    requestAnimationFrame(() => {
        LabState.renderPending = false;
        renderPreviewImage();
    });
}

function renderPreviewImage() {
    if (!LabState.previewCtx || !LabState.genome) return;
    renderCPPNPreview();
}

function renderCPPNPreview(onComplete = null) {
    if (!LabState.renderer || !LabState.previewCanvas || !LabState.genome) return;
    const distanceField = getDistanceFieldForResolution(LAB_DISTANCE_PREVIEW_RESOLUTION);
    LabState.renderer.renderProgressive(LabState.genome, LabState.previewCanvas, onComplete, {
        resolution: LAB_DISTANCE_PREVIEW_RESOLUTION,
        distanceField
    });
}

function setDistanceLoadingVisible(isVisible) {
    const overlay = document.getElementById('distance-loading-overlay');
    if (overlay) overlay.hidden = !isVisible;
}

function runDistanceFieldUpdate() {
    if (!LabState.genome || !LabState.renderer) return;

    setDistanceLoadingVisible(true);
    // double rAF + timeout lets the overlay paint before the synchronous
    // distance-field build and first-frame render block the main thread
    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            setTimeout(() => {
                try {
                    renderCPPNPreview(() => setDistanceLoadingVisible(false));
                } catch (error) {
                    setDistanceLoadingVisible(false);
                    throw error;
                }
            }, 0);
        });
    });
}

async function downloadPreviewImage(resolution = LAB_DOWNLOAD_GIF_RESOLUTION) {
    if (!LabState.genome) return;

    const button = document.getElementById('download-preview-btn');
    const originalText = button ? button.textContent : '';
    const exportResolution = LAB_DOWNLOAD_RESOLUTION_OPTIONS.includes(resolution)
        ? resolution
        : LAB_DOWNLOAD_GIF_RESOLUTION;

    LabState.exportInProgress = true;
    setLabActionsEnabled(true);
    closeDownloadResolutionMenu();
    if (button) {
        button.textContent = `Encoding GIF (${exportResolution})...`;
    }

    try {
        const serializedGenome = serializeGenomeForLab(LabState.genome);
        if (!serializedGenome) {
            throw new Error('No genome available for export.');
        }

        const outputModeManager = getOutputColorModeManager();
        const frameRate = window.CPPN && window.CPPN.GIF_CONFIG && Number.isFinite(window.CPPN.GIF_CONFIG.frameRate)
            ? window.CPPN.GIF_CONFIG.frameRate
            : 15;
        const frameCount = window.CPPN && window.CPPN.GIF_CONFIG && Number.isFinite(window.CPPN.GIF_CONFIG.frameCount)
            ? window.CPPN.GIF_CONFIG.frameCount
            : 45;
        const frameDurationMs = 1000 / Math.max(1, frameRate);

        let blob;
        try {
            const distanceField = getDistanceFieldForResolution(exportResolution);
            blob = await createGifBlobViaWorker(
                serializedGenome,
                {
                    resolution: exportResolution,
                    frameCount,
                    frameDurationMs,
                    outputColorMode: outputModeManager ? outputModeManager.getMode() : 'hsv',
                    distanceField
                },
                (progress) => {
                    if (!button) return;
                    if (!progress || !Number.isInteger(progress.completedFrames) || !Number.isInteger(progress.totalFrames)) {
                        button.textContent = `Encoding GIF (${exportResolution})...`;
                        return;
                    }
                    button.textContent = `Encoding GIF (${exportResolution})... ${progress.completedFrames}/${progress.totalFrames}`;
                }
            );
        } catch (workerError) {
            blob = LabState.renderer.createGifBlob(LabState.genome, {
                resolution: exportResolution,
                distanceField: getDistanceFieldForResolution(exportResolution)
            });
        }

        const genomeId = typeof LabState.genome.id === 'string' && LabState.genome.id
            ? LabState.genome.id
            : 'output';
        await saveBlobToVersionSubdirectory(
            blob,
            `activation-lab-output-${genomeId}.gif`,
            LAB_EXPRESSIONS_DIR
        );
    } catch (error) {
        const message = error instanceof Error ? error.message : 'unknown GIF export error';
        setPreviewStatus(`Could not export GIF: ${message}`);
    } finally {
        LabState.exportInProgress = false;
        setLabActionsEnabled(Boolean(LabState.genome));
        if (button) {
            button.textContent = originalText || 'Download GIF';
        }
    }
}

function createGifBlobViaWorker(genome, options, onProgress) {
    return new Promise((resolve, reject) => {
        if (typeof Worker === 'undefined') {
            reject(new Error('Web Workers are not supported in this browser.'));
            return;
        }

        let settled = false;
        let worker;

        const cleanup = () => {
            if (worker) {
                worker.terminate();
                worker = null;
            }
        };

        const fail = (error) => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(error);
        };

        try {
            worker = new Worker(LAB_GIF_EXPORT_WORKER_PATH);
        } catch (error) {
            fail(error instanceof Error ? error : new Error('Could not create GIF export worker.'));
            return;
        }

        worker.onmessage = (event) => {
            const data = event.data || {};
            if (data.type === 'progress') {
                if (typeof onProgress === 'function') onProgress(data);
                return;
            }

            if (data.type === 'success') {
                if (settled) return;
                settled = true;
                cleanup();
                resolve(new Blob([data.bytes], { type: 'image/gif' }));
                return;
            }

            if (data.type === 'error') {
                const message = typeof data.message === 'string' ? data.message : 'Worker export failed.';
                fail(new Error(message));
            }
        };

        worker.onerror = () => {
            fail(new Error('Worker crashed while exporting GIF.'));
        };

        worker.postMessage({
            type: 'export-gif',
            genome,
            options
        });
    });
}

async function downloadLabGenomeJson() {
    if (!LabState.genome) return;

    const exported = typeof LabState.genome.exportWithLineage === 'function'
        ? LabState.genome.exportWithLineage()
        : null;
    if (!exported || !exported.genome) return;

    const payload = {
        format: 'cppn-activation-lab-genome-v2',
        savedAt: new Date().toISOString(),
        label: LabState.loadedGenomeName || `Genome ${LabState.genome.id}`,
        innovationState: exported.innovationState,
        genome: exported.genome,
        lineage: exported.lineage
    };

    const genomeId = typeof LabState.genome.id === 'string' && LabState.genome.id
        ? LabState.genome.id
        : 'edited';
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    await saveBlobToVersionSubdirectory(
        blob,
        `activation-lab-genome-${genomeId}.json`,
        LAB_ARCHIVE_DIR
    );
}

function setPreviewStatus(text) {
    const container = document.getElementById('preview-status');
    container.innerHTML = '';

    const p = document.createElement('p');
    p.textContent = text;
    container.appendChild(p);
}

function refreshPreviewStatus() {
    const genomeText = LabState.loadedGenomeName || 'No genome loaded';
    setPreviewStatus(`${genomeText} | Preview: 512 x 512 | d follows drawn line regions`);
}

function handleConnectionPickerClick(event) {
    const button = event.target.closest('button[data-conn-index]');
    if (!button || !LabState.visualizer) return;

    const connectionIndex = Number.parseInt(button.dataset.connIndex, 10);
    if (!Number.isInteger(connectionIndex)) return;
    LabState.visualizer.selectConnection(connectionIndex);
}

function renderConnectionPicker() {
    const picker = document.getElementById('connection-picker');
    if (!picker || !LabState.genome) return;

    picker.innerHTML = '';
    const connections = LabState.genome.connections
        .map((conn, index) => ({ conn, index }))
        .filter(({ conn }) => conn && conn.enabled);

    if (connections.length === 0) {
        const message = document.createElement('p');
        message.className = 'placeholder';
        message.textContent = 'No enabled connections';
        picker.appendChild(message);
        return;
    }

    connections.forEach(({ conn, index }, order) => {
        const fromNode = LabState.genome.nodes.get(conn.fromId);
        const toNode = LabState.genome.nodes.get(conn.toId);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'connection-chip';
        button.dataset.connIndex = String(index);
        button.textContent = String(order + 1);
        button.title = `${formatNodeLabel(fromNode)} -> ${formatNodeLabel(toNode)} (#${index})`;
        picker.appendChild(button);
    });

    updateConnectionPickerSelection();
}

function updateConnectionPickerSelection() {
    const picker = document.getElementById('connection-picker');
    if (!picker) return;

    picker.querySelectorAll('button[data-conn-index]').forEach((button) => {
        const connectionIndex = Number.parseInt(button.dataset.connIndex, 10);
        const isActive = Number.isInteger(connectionIndex) && connectionIndex === LabState.selectedConnectionIndex;
        button.classList.toggle('is-active', isActive);
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initActivationLab);
} else {
    initActivationLab();
}
