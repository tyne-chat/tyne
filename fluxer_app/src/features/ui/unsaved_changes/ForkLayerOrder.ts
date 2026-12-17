// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a layer registered again keeps its place in the Escape order (tyne-chat/tyne#1259).
//
// Escape closes the last layer registered in a window. A modal registers its layer from an effect
// that also depends on its close handler, so a render that changes the handler removes the layer
// (the effect's cleanup) and adds it again, at the end. The settings window's close handler
// changes on every render, so a re-render of the settings window (a setting changed in another
// window is enough) put its layer above the persona editor's, and the next Escape in the editor
// went to the settings window, whose close pops the dialog on top: the editor, edits and all.
// A layer removed and added again within one task is a re-render, not a new layer: it goes back
// where it was.

interface LayerIdentity {
	readonly type: unknown;
	readonly key: unknown;
}

interface RemovedPlace {
	readonly layer: LayerIdentity;
	readonly previous: LayerIdentity | undefined;
	readonly next: LayerIdentity | undefined;
}

let removedPlaces: Array<RemovedPlace> = [];

function sameLayer(a: LayerIdentity, b: LayerIdentity): boolean {
	return a.type === b.type && a.key === b.key;
}

function indexOfLayer(layers: ReadonlyArray<LayerIdentity>, layer: LayerIdentity | undefined): number {
	if (layer == null) return -1;
	return layers.findIndex((candidate) => sameLayer(candidate, layer));
}

/** Notes where a layer is before it is removed; the note lasts until the end of the current task. */
export function forkNoteRemovedLayerPlace(layers: ReadonlyArray<LayerIdentity>, removed: LayerIdentity): void {
	const index = indexOfLayer(layers, removed);
	if (index === -1) return;
	if (removedPlaces.length === 0) {
		queueMicrotask(() => {
			removedPlaces = [];
		});
	}
	removedPlaces.push({
		layer: {type: removed.type, key: removed.key},
		previous: layers[index - 1],
		next: layers[index + 1],
	});
}

/**
 * Puts a layer removed earlier in this task back where it was. False otherwise: a new layer, or one
 * still registered, goes at the end as upstream puts it.
 */
export function forkPlaceReAddedLayer<T extends LayerIdentity>(layers: Array<T>, layer: T): boolean {
	if (indexOfLayer(layers, layer) !== -1) return false;
	const place = removedPlaces.findLast((candidate) => sameLayer(candidate.layer, layer));
	if (place == null) return false;
	const previous = indexOfLayer(layers, place.previous);
	if (previous !== -1) {
		layers.splice(previous + 1, 0, layer);
		return true;
	}
	const next = indexOfLayer(layers, place.next);
	if (next !== -1) {
		layers.splice(next, 0, layer);
		return true;
	}
	return false;
}
