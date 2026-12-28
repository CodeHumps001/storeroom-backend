import prisma from "../lib/prisma";
import { AuthenticatedRequest } from "../middleware/authMiddleware";
import { Response } from "express";
import bcrypt from "bcrypt";
import { checkStaffLimit } from "../lib/checkLimit";
import { emitPlatformUpdate } from "../lib/realtime";

const inviteStaff = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ status: "failed", message: "Unauthorized" });
  }

  try {
    const limitError = await checkStaffLimit(req.user.organizationId);
    if (limitError) return res.status(403).json({ status: "failed", message: limitError });
    const { name, email } = req.body;
    const role = req.body.role === "BRANCH_MANAGER" ? "BRANCH_MANAGER" : "CASHIER";
    const allBranchesAccess = role === "BRANCH_MANAGER" && req.body.allBranchesAccess === true;
    const mainBranch = !req.body.branchId && !allBranchesAccess
      ? await prisma.branch.findFirst({
          where: { organizationId: req.user.organizationId, isMainBranch: true },
          select: { id: true },
        })
      : null;
    const branchId =
      typeof req.body.branchId === "string" ? req.body.branchId : mainBranch?.id ?? null;
    if (branchId) {
      const branch = await prisma.branch.findFirst({
        where: { id: branchId, organizationId: req.user.organizationId, isActive: true },
        select: { id: true },
      });
      if (!branch) return res.status(400).json({ status: "failed", message: "Invalid branch" });
    }
    const userExist = await prisma.user.findUnique({ where: { email } });
    if (userExist) {
      return res
        .status(409)
        .json({ status: "failed", message: "User already exist" });
    }

    const tempPassword = Math.random().toString(36).slice(-8);
    const hashTempPass = await bcrypt.hash(tempPassword, 10);

    const newUser = await prisma.user.create({
      data: {
        name,
        email,
        role,
        password: hashTempPass,
        organizationId: req.user.organizationId,
        branchId,
        allBranchesAccess,
      },
      include: {
        organization: {
          select: { organizationName: true },
        },
      },
    });

    // Send email using Brevo API (fetch)
    const response = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "api-key": process.env.BREVO_API_KEY,
      },
      body: JSON.stringify({
        sender: { name: "Storeroom", email: "codehumps00233@gmail.com" },
        to: [{ email: email }],
        subject: "Welcome to Storeroom",
        htmlContent: `
          <!DOCTYPE html>
          <html>
          <head>
            <meta charset="utf-8">
            <title>Welcome to Storeroom</title>
            <style>
              body { font-family: Arial, sans-serif; line-height: 1.6; color: #1a1a1a; }
              .container { max-width: 500px; margin: 0 auto; padding: 20px; }
              .header { text-align: center; padding: 20px 0; border-bottom: 2px solid #f97316; }
              .logo { font-size: 24px; font-weight: bold; }
              .logo span:first-child { color: #000; }
              .logo span:last-child { color: #f97316; }
              .content { padding: 30px 0; }
              .footer { text-align: center; padding-top: 20px; border-top: 1px solid #e5e5e5; font-size: 12px; color: #666; }
            </style>
          </head>
          <body>
            <div class="container">
              <div class="header">
                <div class="logo">
                  <span>Store</span><span>room</span>
                </div>
              </div>
              <div class="content">
                <h2>You have been invited to join ${newUser.organization.organizationName}</h2>
                <p>Your login credentials:</p>
                <p><strong>Email:</strong> ${email}</p>
                <p><strong>Temporary Password:</strong> ${tempPassword}</p>
                <p>Please login and change your password.</p>
                <p><a href="${process.env.FRONTEND_URL}login" style="display: inline-block; background-color: #f97316; color: white; padding: 10px 20px; text-decoration: none; border-radius: 5px;">Login to Storeroom</a></p>
              </div>
              <div class="footer">
                <p>Storeroom · Smart Inventory Management for African Businesses</p>
              </div>
            </div>
          </body>
          </html>
        `,
      }),
    });

    if (!response.ok) {
      const errorData = await response.json();
      console.error("Brevo API error:", errorData);
      throw new Error("Failed to send invitation email");
    }

    res
      .status(201)
      .json({ status: "success", message: "Cashier added successfully" });
  } catch (err: any) {
    res.status(500).json({ status: "failed", message: err.message });
  }
};

const getStaff = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ status: "failed", message: "Unauthorized" });
  }
  try {
    const staff = await prisma.user.findMany({
      where: { organizationId: req.user.organizationId },
      select: {
        id: true,
        name: true,
        email: true,
        avatarUrl: true,
        role: true,
        branchId: true,
        branch: { select: { name: true } },
        createdAt: true,
      },
    });
    res.status(200).json({ status: "success", data: staff });
  } catch (err: any) {
    res.status(500).json({ status: "failed", message: err.message });
  }
};

const updateStaffAvatar = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ status: "failed", message: "Unauthorized" });
  }
  const file = (req as AuthenticatedRequest & { file?: Express.Multer.File }).file;
  if (!file?.path) {
    return res.status(400).json({ status: "failed", message: "Select a profile image to upload" });
  }
  try {
    const { id } = req.params as { id: string };
    const target = await prisma.user.findFirst({
      where: { id, organizationId: req.user.organizationId },
      select: { id: true, role: true },
    });
    if (!target) return res.status(404).json({ status: "failed", message: "Staff member not found" });

    const user = await prisma.user.update({
      where: { id: target.id },
      data: { avatarUrl: file.path },
      select: { id: true, avatarUrl: true },
    });
    if (target.role === "OWNER") {
      emitPlatformUpdate(["stores", "owners"]);
    }
    return res.status(200).json({ status: "success", data: user });
  } catch (err) {
    console.error("Updating staff profile image failed:", err);
    return res.status(500).json({ status: "failed", message: "Could not save the profile image" });
  }
};

const deleteStaff = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ status: "failed", message: "Unauthorized" });
  }
  try {
    const { id } = req.params as { id: string };

    // Prevent deleting yourself
    if (id === req.user.userId) {
      return res.status(400).json({
        status: "failed",
        message: "You cannot remove yourself",
      });
    }

    await prisma.user.delete({
      where: { id, organizationId: req.user.organizationId },
    });

    res
      .status(200)
      .json({ status: "success", message: "Staff member removed" });
  } catch (err: any) {
    res.status(500).json({ status: "failed", message: err.message });
  }
};

export default { inviteStaff, getStaff, updateStaffAvatar, deleteStaff };
