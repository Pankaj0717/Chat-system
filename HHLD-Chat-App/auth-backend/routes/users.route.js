import express from "express"
import verifyToken from "../middleware/verifyToken.js";
import getUsers from "../controllers/user.controller.js";

import { readChatToken } from "../controllers/session.controller.js";

const router = express.Router();

router.get('/', verifyToken, getUsers);

router.get('/chat-directory', readChatToken, getUsers);

export default router;