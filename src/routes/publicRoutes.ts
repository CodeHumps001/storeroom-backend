import express from "express";
import voucherController from "../controllers/voucherController";
import publicController from "../controllers/publicController";

const router = express.Router();

// No login: customers open their voucher link on their own phone
router.get("/plans", publicController.getPlans);
router.get("/vouchers/:code", voucherController.publicVoucher);

export default router;