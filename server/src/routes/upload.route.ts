import express, { type RequestHandler } from 'express'
import multer from 'multer'
import * as carController from '../controllers/car.controller.js'
import * as agentController from '../controllers/agent.controller.js'
import * as uploadsController from '../controllers/upload.controller.js'
import { validateAgentQuery } from '../middlewares/agent-query.middleware.js'
import { uploadLimiter } from '../middlewares/rate-limit.middleware.js'
import { agentPaymentMiddleware } from '../middlewares/x402.middleware.js'

const upload = multer()

// x402 priced the request from the size validateAgentQuery checked, so buffer
// no more than that: one file and no text fields (the SDK sends none). busboy
// reports the limit once a file reaches it, so allow one byte more.
const agentUpload: RequestHandler = (req, res, next) =>
  multer({
    limits: {
      fileSize: (res.locals.agentQuery?.size ?? 0) + 1,
      files: 1,
      fields: 0,
    },
  }).single('file')(req, res, (err) => {
    if (!err) return next()
    // files stay in memory, so every error here comes from the request body:
    // a limit, or a truncated or malformed form
    return res.status(400).json({
      message:
        err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
          ? 'File is larger than the "size" that was paid for'
          : err.message,
    })
  })

export const uploadsRouter = express.Router()

// reject a bad size or duration before the payment gate prices it
uploadsRouter.post('/agent', validateAgentQuery)

// x402 payment gate
if (agentPaymentMiddleware) uploadsRouter.post('/agent', agentPaymentMiddleware)

uploadsRouter.post(
  '/deposit',
  upload.fields([{ name: 'file' }]),
  uploadsController.deposit,
)
uploadsRouter.post(
  '/deposit-usdfc',
  upload.fields([{ name: 'file' }]),
  uploadsController.depositUsdFC,
)
uploadsRouter.post(
  '/file',
  uploadLimiter,
  upload.single('file'),
  uploadsController.uploadFile,
)
uploadsRouter.post(
  '/files',
  uploadLimiter,
  upload.array('file'),
  uploadsController.uploadFiles,
)
uploadsRouter.get('/history', uploadsController.getUploadHistory)
uploadsRouter.post('/confirm', uploadsController.confirmUpload)
uploadsRouter.post('/quote', carController.quoteCar)
// no uploadLimiter: it would lock out a payer who has to retry. The handler
// reads a body only for an upload that is paid for, within a memory budget.
uploadsRouter.post('/car', carController.uploadCar)
uploadsRouter.post('/fil/verify-payment', uploadsController.verifyUsdFcPayment)

uploadsRouter.post('/agent', agentUpload, agentController.uploadAgentFile)
