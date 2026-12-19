import express from 'express'
import multer from 'multer'
import * as uploadController from '../controllers/upload.controller.js'
import { depositLimiter } from '../middlewares/rate-limit.middleware.js'

const upload = multer()

export const solanaRouter = express.Router()

solanaRouter.post(
  '/deposit',
  depositLimiter,
  upload.fields([{ name: 'file' }]),
  uploadController.deposit,
)
