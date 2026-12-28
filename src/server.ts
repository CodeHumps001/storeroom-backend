import dotenv from "dotenv";
dotenv.config();
import { createServer } from "http";
import app from "./app";
import { attachRealtime } from "./lib/realtime";

const PORT: number = Number(process.env.PORT) || 3001;
const server = createServer(app);
attachRealtime(server);
server.listen(PORT, () => {
  console.log(`Storeroom server listening on port ${PORT}`);
  console.log(`Keep building the future`);
});
