import { hashUploadBlob } from './upload-hash'

self.addEventListener('message', async (event: MessageEvent<{ file: Blob }>) => {
  try {
    const result = await hashUploadBlob(event.data.file, percent => self.postMessage({ type: 'progress', percent }))
    self.postMessage({ type: 'done', result })
  } catch {
    self.postMessage({ type: 'error', message: 'The file could not be prepared. Choose it again to retry.' })
  }
})
