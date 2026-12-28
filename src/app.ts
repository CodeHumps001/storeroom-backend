import dotenv from "dotenv";
dotenv.config();
import express from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import cors from "cors";
import healthRouter from "./routes/healthRoutes";
import authRouter from "./routes/authRoutes";
import categoryRouter from "./routes/categoryRoutes";
import productRouter from "./routes/productRoutes";
import salesRouter from "./routes/salesRoutes";
import staffRouter from "./routes/staffRoutes";
import reportRouter from "./routes/reportRoutes";
import paymentRoutes from "./routes/paymentRoutes";
import organizationRouter from "./routes/organizationRoutes";
import creditRouter from "./routes/creditRoutes";
import contactRouter from "./routes/contactRoutes";
import statsRouter from "./routes/statsRoutes";
import scanRouter from "./routes/scanRoutes";
import couponRouter from "./routes/couponRoutes";
import voucherRouter from "./routes/voucherRoutes";
import publicRouter from "./routes/publicRoutes";
import branchRouter from "./routes/branchRoutes";
import notificationRouter from "./routes/notificationRoutes";
import superAdminRouter from "./routes/superAdminRoutes";
import insightsRouter from "./routes/insightsRoutes";
import withdrawalRouter from "./routes/withdrawalRoutes";

const app = express();
app.set("trust proxy", 1); // Add this line
app.use(helmet());

app.use(
  cors({
    origin: "*",
    credentials: false,
  }),
);

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 1000, // max 100 requests per IP per window
  message: {
    status: "failed",
    message: "Too many requests, please try again later",
  },
});

app.use("/api", limiter);

app.use("/api/v1/payments/webhook", express.raw({ type: "application/json" }));
app.use(express.json());

//Routes
app.use("/api/v1/health", healthRouter);
app.use("/api/v1/auth", authRouter);
app.use("/api/v1/categories", categoryRouter);
app.use("/api/v1/products", productRouter);
app.use("/api/v1/branches", branchRouter);
app.use("/api/v1/notifications", notificationRouter);
app.use("/api/v1/super-admin", superAdminRouter);
app.use("/api/v1/sales", salesRouter);
app.use("/api/v1/staff", staffRouter);
app.use("/api/v1/reports", reportRouter);
app.use("/api/v1/payments", paymentRoutes);

app.use("/api/v1/organization", organizationRouter);
app.use("/api/v1/credits", creditRouter);
app.use("/api/v1/contact", contactRouter);
app.use("/api/v1/stats", statsRouter);
app.use("/api/v1/scan", scanRouter);
app.use("/api/v1/coupons", couponRouter);
app.use("/api/v1/vouchers", voucherRouter);
app.use("/api/v1/public", publicRouter);
app.use("/api/v1/insights", insightsRouter);
app.use("/api/v1/withdrawals", withdrawalRouter);



export default app;
