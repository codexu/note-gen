import emitter, { type CanvasImageInsertion } from '@/lib/emitter'
import { createImageNode, type SavedCanvasImage } from './image'
import useCanvasStore from '@/stores/canvas'

export function isCurrentCanvas(id: string) {
  const state = useCanvasStore.getState()
  return state.activeCanvasId === id && state.projects.some(project => project.id === id && !project.deletedAt)
}

export async function insertGeneratedImage(canvasId: string, image: SavedCanvasImage, signal?: AbortSignal) {
  return (await insertGeneratedImages(canvasId, [image], signal))?.[0]
}

export async function insertGeneratedImages(canvasId: string, images: SavedCanvasImage[], signal?: AbortSignal) {
  if (!images.length || !isCurrentCanvas(canvasId)) return
  const state = useCanvasStore.getState()
  if (!state.documents[canvasId]) await state.loadProject(canvasId)
  if (signal?.aborted || !isCurrentCanvas(canvasId)) return

  // A mounted editor owns the latest strokes and the actual viewport.
  const request: CanvasImageInsertion = { canvasId, images }
  emitter.emit('canvas-insert-image', request)
  if (request.nodeIds) return request.nodeIds

  // On mobile the linked editor may be unmounted while chat is visible.
  const store = useCanvasStore.getState()
  const document = store.documents[canvasId]
  const project = store.projects.find(item => item.id === canvasId)
  if (!document || !project) return
  const { nodes, edges } = document
  const right = nodes.reduce((max, node) => Math.max(max, node.position.x + (node.width ?? 240)), 0)
  const added = images.map((image, index) => createImageNode(image, { x: right + 240 + index * 432, y: 240 }))
  const nodeIds = added.map(node => node.id)
  const limit = nodes.length > 500 ? 10 : nodes.length > 250 ? 20 : 50
  store.updateHistory(canvasId, {
    undo: [...(project.history?.undo ?? []).slice(1 - limit), { nodes, edges }],
    redo: [],
  })
  store.updateDocument(canvasId, { ...document, nodes: [...nodes, ...added] })
  store.setPendingFocus({ canvasId, nodeIds })
  return nodeIds
}
