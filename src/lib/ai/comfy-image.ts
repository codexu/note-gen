import { invokeAiBinary, invokeAiJson, invokeAiMultipart, type AiRequestConfig } from './tauri-client'

interface WorkflowOutput {
  images?: { filename: string; subfolder?: string; type: string }[]
}
interface WorkflowHistory {
  status?: { status_str?: string; completed?: boolean }
  outputs?: Record<string, WorkflowOutput>
}

export async function runComfyImage(config: AiRequestConfig, workflow: string, prompt: string, negative: string,
  size: string, signal: AbortSignal, reference?: File) {
  if (!workflow.includes('{{prompt}}')) throw new Error('ComfyUI API workflow requires {{prompt}}')
  const graph: unknown = JSON.parse(workflow)
  if (!graph || typeof graph !== 'object' || Array.isArray(graph) || 'nodes' in graph) {
    throw new Error('Expected ComfyUI workflow in API format')
  }
  const [width, height] = (size === 'auto' ? '1024x1024' : size).split('x').map(Number)
  const tokens: Record<string, string | number> = {
    prompt, negative, width, height, seed: crypto.getRandomValues(new Uint32Array(1))[0],
  }
  if (workflow.includes('{{image}}')) {
    if (!reference) throw new Error('ComfyUI workflow requires a reference image')
    const upload = await invokeAiMultipart<{ name: string }>({
      config, path: '/upload/image', fileFieldName: 'image',
      file: { bytes: Array.from(new Uint8Array(await reference.arrayBuffer())), fileName: crypto.randomUUID() + '.png', contentType: 'image/png' },
    }, signal)
    tokens.image = upload.name
  }
  // Replace input values only. User text can never add nodes to the workflow.
  for (const node of Object.values(graph)) {
    if (!node || typeof node.class_type !== 'string' || !node.inputs) throw new Error('Invalid ComfyUI API node')
    for (const [key, value] of Object.entries(node.inputs)) {
      if (typeof value !== 'string') continue
      const single = /^\{\{(width|height|seed)\}\}$/.exec(value)
      node.inputs[key] = single ? tokens[single[1]] : value.replace(/\{\{(image|prompt|negative|seed|width|height)\}\}/g,
        (_, token: string) => String(tokens[token]))
    }
  }
  const { prompt_id: id } = await invokeAiJson<{ prompt_id: string }>({
    config, path: '/prompt', method: 'POST', body: { prompt: graph },
  }, signal)
  if (!id || !/^[\w-]+$/.test(id)) throw new Error('ComfyUI rejected the workflow')
  const deadline = Date.now() + 300000
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 1200))
    signal.throwIfAborted()
    const history = await invokeAiJson<Record<string, WorkflowHistory>>({ config, path: '/history/' + id, method: 'GET' }, signal)
    const task = history[id]
    if (!task) continue
    if (task.status?.status_str === 'error') throw new Error('ComfyUI workflow failed')
    const image = Object.values(task.outputs ?? {}).flatMap(node => node.images ?? []).find(item => item.type === 'output')
    if (image) {
      const params = new URLSearchParams({ filename: image.filename, type: 'output', subfolder: image.subfolder ?? '' })
      return new Uint8Array(await invokeAiBinary({ config, path: '/view?' + params, method: 'GET' }, signal))
    }
    if (task.status?.completed) throw new Error('ComfyUI workflow requires a SaveImage output')
  }
  throw new Error('ComfyUI timeout')
}
