import express from 'express'
import * as uploadController from '../controllers/upload.controller.js'
import { upload } from '../middlewares/upload.middleware.js'

export const solanaRouter = express.Router()

solanaRouter.post(
  '/deposit',
  upload.fields([{ name: 'file' }]),
  uploadController.deposit,
)
