import { Request, Response } from "express";
import { getPlanConfig } from "../lib/subscription";

const getPlans = async (_req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  try {
    const config = await getPlanConfig();
    res.status(200).json({
      status: "success",
      data: {
        ...config,
        freeProductLimit: config.freeProductLimit,
        freeBranchLimit: config.freeBranchLimit,
        freeStaffLimit: config.freeStaffLimit,
      },
    });
  } catch (err: any) {
    res.status(500).json({ status: "failed", message: err.message });
  }
};

export default { getPlans };
