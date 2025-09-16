import express from 'express'
import { fixRepo } from '../controller/fixes.controller.js'



const router=express.Router()


router.post('/fix',fixRepo)



export default router