import express from 'express'
import scanRoutes from './src/routes/scan.routes.js'
import fixesRoutes from './src/routes/fixes.routes.js'
import dotenv from 'dotenv'
dotenv.config()

const app=express()

app.use(express.json());

app.get("/", (req, res) => {
  res.send("🚀 Dependabot Tool Server Running!");
});
app.use('/api',scanRoutes)
app.use('/api',fixesRoutes)


app.listen(4000,()=>{
    console.log("server is running on port 4000")
})