import type { RequestHandler } from 'express'
import multer from 'multer'

/** Most file data one request may carry. Keep the site's limit the same. */
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024
// room for the form's own fields and boundaries
const FORM_OVERHEAD_BYTES = 1024 * 1024

const multerUpload = multer({ limits: { fileSize: MAX_UPLOAD_BYTES } })

// multer keeps files in memory, so an oversized request has to be refused
// before or while it is read, not after
const limited =
  (parse: RequestHandler): RequestHandler =>
  (req, res, next) => {
    const tooLarge = () =>
      res.status(413).json({
        message: `Upload is too large. The limit is ${MAX_UPLOAD_BYTES / 1024 / 1024} MB per upload`,
      })

    if (
      Number(req.headers['content-length']) >
      MAX_UPLOAD_BYTES + FORM_OVERHEAD_BYTES
    )
      return tooLarge()

    parse(req, res, (err) =>
      err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
        ? tooLarge()
        : next(err),
    )
  }

export const upload = {
  single: (field: string) => limited(multerUpload.single(field)),
  array: (field: string) => limited(multerUpload.array(field)),
  fields: (fields: ReadonlyArray<multer.Field>) =>
    limited(multerUpload.fields(fields)),
}
