import { chatOrigins } from "./chatOrigins.js";
import mongoose from "mongoose";
import express from "express"
import dotenv from "dotenv"
import authRouter from "./routes/auth.route.js"
import usersRouter from "./routes/users.route.js"
import keysRouter from "./routes/keys.route.js";
import connectToMongoDB from "./db/connectToMongoDB.js";
import cors from "cors";
import cookieParser from "cookie-parser";

dotenv.config();
const PORT = process.env.PORT || 5000;

const origin = chatOrigins();
const app = express();
app.use(express.json());
app.use(cookieParser());
app.use(cors({
  credentials: true,
  origin
 }));
 

app.use((req, res, next) => {
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && req.headers.origin && !origin.includes(req.headers.origin)) {
        return res.status(403).json({ message: "Origin not allowed" });
    }
    next();
});
app.use('/auth', authRouter);
app.use('/users', usersRouter);
app.use('/keys', keysRouter);

app.get('/healthz', (req, res) => {
    const healthy = mongoose.connection.readyState === 1 && Boolean(process.env.JWT_SECRET);
    res.status(healthy ? 200 : 503).json({ status: healthy ? "ok" : "unavailable" });
});

app.get('/', (req, res) => {
  res.send('Congratulations HHLD Folks!');
});

app.listen(PORT, () => {
  connectToMongoDB();
  console.log(`Server is listening at http://localhost:${PORT}`);
});
