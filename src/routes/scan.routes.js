import express from 'express'
import { scanRepo } from '../controller/scan.controller.js'



const router=express.Router()


router.post('/scan',scanRepo)



export default router