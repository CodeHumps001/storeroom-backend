import express from "express";
import branchController from "../controllers/branchController";
import { authMIddleware } from "../middleware/authMiddleware";
import restrictTo from "../middleware/restrict";

const router = express.Router();

router.use(authMIddleware);
router.get("/", branchController.getBranches);
router.post("/", restrictTo("OWNER"), branchController.createBranch);
router.patch("/:id", restrictTo("OWNER"), branchController.updateBranch);
router.patch("/staff/:userId", restrictTo("OWNER"), branchController.assignStaff);
router.get("/:id/stock", branchController.getStock);
router.post("/transfers", restrictTo("OWNER"), branchController.transferStock);

export default router;
