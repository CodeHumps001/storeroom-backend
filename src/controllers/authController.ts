import { Response, Request } from "express";
import prisma from "../lib/prisma";
import bcrypt from "bcrypt";
import crypto from "crypto";
import jwt, { SignOptions } from "jsonwebtoken";
import { AuthenticatedRequest } from "../middleware/authMiddleware";
import { getPlanConfig } from "../lib/subscription";
import { getOrganizationEntitlements } from "../lib/subscription";
import { dispatchPushNotifications } from "../lib/webPush";
import { emitOrganizationUpdate, emitPlatformUpdate } from "../lib/realtime";
import { normalizeGhanaPhone } from "../lib/phone";
import smsService from "../lib/sms";
import { OrganizationType } from "@prisma/client";

//register organization + user
const authRegister = async (req: Request, res: Response) => {
  try {
    // 1. Read input from req.body (org details + user details)
    const {
      organizationName,
      organizationType,
      location,
      contact,
      name,
      email,
      password,
    } = req.body;

    const normalizedContact = normalizeGhanaPhone(contact);
    if (!normalizedContact) {
      return res.status(400).json({
        status: "failed",
        message: "Enter a valid Ghanaian number, such as 0241234567 or +233241234567",
      });
    }
    if (!Object.values(OrganizationType).includes(organizationType)) {
      return res.status(400).json({ status: "failed", message: "Choose a valid organization type" });
    }

    // 2. Check if user email already exists
    const user = await prisma.user.findUnique({ where: { email } });
    if (user) {
      return res
        .status(409)
        .json({ status: "failed", message: "User already exist" });
    }

    // 3. Hash the password
    const hashPassword = await bcrypt.hash(password, 10);

    // 4. Create Organization + User together in one DB transaction
    const organizationProfile = await prisma.organization.create({
      data: {
        organizationName,
        organizationType,
        location,
        contact: normalizedContact,
        plan: "FREE",
        subscriptionStatus: "ACTIVE",
        approvalStatus: "PENDING",
        branches: {
          create: {
            name: "Main Branch",
            location,
            isMainBranch: true,
          },
        },
        users: {
          create: {
            name,
            email,
            password: hashPassword,
            role: "OWNER",
            allBranchesAccess: true,
          },
        },
      },
      include: {
        users: {
          select: { id: true, name: true, email: true, role: true },
        },
      },
    });
    emitPlatformUpdate(["stores", "branches", "subscriptions", "trials"]);

    res.status(201).json({
      status: "success",
      message: "Your account is awaiting Storeroom admin approval. We will text you when it is approved.",
      data: organizationProfile,
    });
  } catch (err: any) {
    return res
      .status(500)
      .json({ status: "Something went wrong", message: err.message });
  }
};

//login user
const authLogin = async (req: Request, res: Response) => {
  try {
    // 1. Read email and password from req.body
    const { email, password } = req.body;
    // 2. Find user by email — if not found, return 401
    const user = await prisma.user.findUnique({
      where: { email },
    });
    if (!user) {
      return res
        .status(401)
        .json({ status: "failed", message: "invalid email or password" });
    }
    // 3. Compare password with bcrypt — if wrong, return 401
    const comparePassword = await bcrypt.compare(password, user.password);
    if (!comparePassword) {
      return res
        .status(401)
        .json({ status: "failed", message: "invalid email or password" });
    }
    const organization = await prisma.organization.findUnique({
      where: { id: user.organizationId },
      select: { approvalStatus: true },
    });
    if (!organization || organization.approvalStatus !== "APPROVED") {
      return res.status(403).json({
        status: "failed",
        message: organization?.approvalStatus === "REJECTED"
          ? "This organization was not approved. Contact Storeroom support for assistance."
          : "Your organization is awaiting admin approval. We will send an SMS when access is approved.",
      });
    }
    // 4. Generate JWT with userId, organizationId, role
    const options: SignOptions = { expiresIn: "7d" };
    const token = jwt.sign(
      {
        userId: user.id,
        organizationId: user.organizationId,
        role: user.role,
        branchId: user.branchId,
        allBranchesAccess: user.allBranchesAccess,
      } as object,
      process.env.JWT_SECRET as string,
      options,
    );
    // 5. Return user + token
    const { password: _, ...safeUser } = user;
    res.status(200).json({ status: "success", data: safeUser, token });
  } catch (err: any) {
    return res
      .status(500)
      .json({ status: "Something went wrong", message: err.message });
  }
};

const sendApprovalSms = async (organizationId: string) => {
  const organization = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { organizationName: true, contact: true, approvalStatus: true },
  });
  if (!organization) throw new Error("ORGANIZATION_NOT_FOUND");
  if (organization.approvalStatus !== "APPROVED") throw new Error("ORGANIZATION_NOT_APPROVED");

  try {
    await smsService.sendSMS(
      organization.contact,
      `Storeroom: ${organization.organizationName} is approved. You can now sign in and start managing your store.`,
    );
  } catch (error) {
    console.error("Could not send organization approval SMS:", error);
    await prisma.organization.update({
      where: { id: organizationId },
      data: { approvalSmsError: "SMS delivery failed. Check SMS provider configuration and retry." },
    });
    return false;
  }
  await prisma.organization.update({
    where: { id: organizationId },
    data: { approvalSmsSentAt: new Date(), approvalSmsError: null },
  });
  return true;
};

const approveOrganization = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id } = req.params as { id: string };
    const approved = req.body.approved;
    if (typeof approved !== "boolean") {
      return res.status(400).json({ status: "failed", message: "Provide approved as true or false" });
    }
    const current = await prisma.organization.findUnique({
      where: { id },
      select: { id: true, approvalStatus: true },
    });
    if (!current || current.id === "platform") {
      return res.status(404).json({ status: "failed", message: "Organization not found" });
    }
    const canReview = current.approvalStatus === "PENDING" ||
      (approved && current.approvalStatus === "REJECTED");
    if (!canReview) {
      return res.status(409).json({ status: "failed", message: "This organization has already been reviewed" });
    }

    const now = new Date();
    const config = approved ? await getPlanConfig() : null;
    const updated = await prisma.organization.updateMany({
      where: { id, approvalStatus: current.approvalStatus },
      data: approved
        ? {
            approvalStatus: "APPROVED",
            approvalReviewedById: req.user?.userId,
            trialStart: now,
            trialEnd: new Date(now.getTime() + config!.trialLengthDays * 86400000),
          }
        : {
            approvalStatus: "REJECTED",
            approvalReviewedById: req.user?.userId,
          },
    });
    if (updated.count !== 1) {
      return res.status(409).json({ status: "failed", message: "This organization has already been reviewed" });
    }

    const smsSent = approved ? await sendApprovalSms(id) : false;
    emitPlatformUpdate(["stores", "approvals", "subscriptions", "trials"]);
    return res.status(200).json({
      status: "success",
      data: { approvalStatus: approved ? "APPROVED" : "REJECTED", smsSent },
      message: approved
        ? smsSent
          ? "Organization approved and SMS sent."
          : "Organization approved, but the SMS could not be sent. Retry delivery from the approvals list."
        : "Organization rejected.",
    });
  } catch (err: any) {
    return res.status(500).json({ status: "failed", message: err.message });
  }
};

const retryApprovalSms = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id } = req.params as { id: string };
    const smsSent = await sendApprovalSms(id);
    emitPlatformUpdate(["approvals"]);
    return res.status(smsSent ? 200 : 502).json({
      status: smsSent ? "success" : "failed",
      message: smsSent ? "Approval SMS sent." : "SMS delivery failed. Check SMS provider configuration and retry.",
    });
  } catch (err: any) {
    if (err instanceof Error && err.message === "ORGANIZATION_NOT_FOUND") {
      return res.status(404).json({ status: "failed", message: "Organization not found" });
    }
    if (err instanceof Error && err.message === "ORGANIZATION_NOT_APPROVED") {
      return res.status(409).json({ status: "failed", message: "Only approved organizations can receive an approval SMS" });
    }
    console.error("Could not retry organization approval SMS:", err);
    return res.status(500).json({ status: "failed", message: "Could not retry approval SMS" });
  }
};

//find me
const getMe = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const me = await prisma.user.findUnique({
      where: { id: req.user?.userId },
      include: {
        organization: {
          select: {
            organizationName: true,
            organizationType: true,
            location: true,
            contact: true,
            logoUrl: true,
            shopImageUrls: true,
            plan: true,
            subscriptionStatus: true,
            subscriptionExpiry: true,
            currentPeriodEnd: true,
            trialStart: true,
            trialEnd: true,
            isSuspended: true,
            branches: {
              where: { isActive: true },
              select: { id: true, name: true, location: true, isMainBranch: true },
              orderBy: { createdAt: "asc" },
            },
          },
        },
        branch: { select: { id: true, name: true } },
      },
    });

    if (me == null) {
      return res
        .status(404)
        .json({ status: "failed", message: "user not found" });
    }

    // Calculate trial status with proper type checking
    const now = new Date();
    const trialEnd = me.organization.trialEnd as Date | null;
    const paidPeriodEnd =
      me.organization.currentPeriodEnd ?? me.organization.subscriptionExpiry;
    if (
      me.organization.plan === "PRO" &&
      paidPeriodEnd &&
      paidPeriodEnd <= now &&
      (!trialEnd || trialEnd <= now)
    ) {
      await prisma.organization.update({
        where: { id: me.organizationId },
        data: { plan: "FREE", subscriptionStatus: "EXPIRED" },
      });
      emitOrganizationUpdate(me.organizationId, {
        branchId: null,
        entities: ["subscription", "organization"],
      });
      me.organization.plan = "FREE";
      me.organization.subscriptionStatus = "EXPIRED";
    }
    let isTrialActive = false;
    let daysLeft = 0;

    if (
      trialEnd &&
      trialEnd instanceof Date &&
      trialEnd.getTime() > now.getTime()
    ) {
      isTrialActive = true;
      daysLeft = Math.ceil(
        (trialEnd.getTime() - now.getTime()) / (1000 * 60 * 60 * 24),
      );
    }

    if (trialEnd && isTrialActive && daysLeft <= 3) {
      const noticeStart = new Date(trialEnd.getTime() - 3 * 86400000);
      const existing = await prisma.notification.findFirst({
        where: {
          organizationId: me.organizationId,
          type: "SUBSCRIPTION",
          title: "Free trial ending soon",
          createdAt: { gte: noticeStart },
        },
        select: { id: true },
      });
      if (!existing) {
        const notification = await prisma.notification.create({
          data: {
            organizationId: me.organizationId,
            userId: me.id,
            type: "SUBSCRIPTION",
            title: "Free trial ending soon",
            message: `Your Storeroom trial ends in ${daysLeft} day(s). Upgrade to keep Pro features.`,
            link: "/settings",
          },
        });
        void dispatchPushNotifications([notification.id]).catch((error) => {
          console.error("Dispatching trial notification failed:", error);
        });
      }
    } else if (trialEnd && !isTrialActive && trialEnd <= now) {
      const existing = await prisma.notification.findFirst({
        where: {
          organizationId: me.organizationId,
          type: "SUBSCRIPTION",
          title: "Free trial ended",
          createdAt: { gte: trialEnd },
        },
        select: { id: true },
      });
      if (!existing) {
        const notification = await prisma.notification.create({
          data: {
            organizationId: me.organizationId,
            userId: me.id,
            type: "SUBSCRIPTION",
            title: "Free trial ended",
            message: "Your store is now using Free plan limits. Existing inventory and branches are unchanged.",
            link: "/settings",
          },
        });
        void dispatchPushNotifications([notification.id]).catch((error) => {
          console.error("Dispatching trial notification failed:", error);
        });
      }
    }

    const { password: _, ...safeMe } = me;
    const entitlements = await getOrganizationEntitlements(me.organizationId);

    res.status(200).json({
      status: "success",
      data: {
        ...safeMe,
        entitlements: {
          effectivePlan: entitlements.pro ? "PRO" : "FREE",
          productLimit: entitlements.productLimit,
          branchLimit: entitlements.branchLimit,
          staffLimit: entitlements.staffLimit,
          suspended: entitlements.suspended,
        },
        trial: {
          isActive: isTrialActive,
          daysLeft: daysLeft,
          endsAt: trialEnd,
        },
      },
    });
  } catch (err) {
    console.error("GET /auth/me failed:", err);
    return res
      .status(500)
      .json({ status: "failed", message: "Something went wrong" });
  }
};
const forgotPassword = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({
        status: "failed",
        message: "Email is required",
      });
    }

    const user = await prisma.user.findUnique({ where: { email } });

    // Always return success for security (don't reveal if email exists)
    if (!user) {
      return res.status(200).json({
        status: "success",
        message: "If that email exists, a reset link has been sent",
      });
    }

    const rawToken = crypto.randomBytes(32).toString("hex");
    const hashedToken = crypto
      .createHash("sha256")
      .update(rawToken)
      .digest("hex");

    await prisma.user.update({
      where: { email },
      data: {
        resetToken: hashedToken,
        resetTokenExpiry: new Date(Date.now() + 15 * 60 * 1000), // 15 minutes
      },
    });

    const resetUrl = `${process.env.FRONTEND_URL}reset-password?token=${rawToken}`;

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
        subject: "Reset your Storeroom password",
        htmlContent: `
          <!DOCTYPE html>
          <html>
          <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Reset Your Password</title>
            <style>
              body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; line-height: 1.6; color: #1a1a1a; }
              .container { max-width: 500px; margin: 0 auto; padding: 20px; }
              .header { text-align: center; padding: 20px 0; border-bottom: 2px solid #f97316; }
              .logo { font-size: 24px; font-weight: bold; }
              .logo span:first-child { color: #000; }
              .logo span:last-child { color: #f97316; }
              .content { padding: 30px 0; }
              .button { display: inline-block; background-color: #f97316; color: white; padding: 12px 24px; text-decoration: none; border-radius: 8px; font-weight: 600; margin: 20px 0; }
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
                <h2>Reset Your Password</h2>
                <p>Hi ${user.name || "there"},</p>
                <p>We received a request to reset your password for your Storeroom account.</p>
                <p>Click the button below to create a new password:</p>
                <div style="text-align: center;">
                  <a href="${resetUrl}" class="button">Reset Password</a>
                </div>
                <p>Or copy and paste this link into your browser:</p>
                <p style="background: #f5f5f5; padding: 10px; border-radius: 5px; word-break: break-all; font-size: 12px;">
                  ${resetUrl}
                </p>
                <p>This link expires in <strong>15 minutes</strong>.</p>
                <p>If you didn't request this, please ignore this email. Your password will remain unchanged.</p>
              </div>
              <div class="footer">
                <p>Storeroom · Smart Inventory Management for African Businesses</p>
                <p>© ${new Date().getFullYear()} Storeroom. All rights reserved.</p>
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
      throw new Error("Failed to send email");
    }

    res.status(200).json({
      status: "success",
      message: "If that email exists, a reset link has been sent",
    });
  } catch (err: any) {
    console.error("Forgot password error:", err);
    return res.status(500).json({ status: "failed", message: err.message });
  }
};

const resetPassword = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { token, newPassword } = req.body;
    const hashToken = crypto.createHash("sha256").update(token).digest("hex");
    const user = await prisma.user.findFirst({
      where: {
        resetToken: hashToken,
        resetTokenExpiry: { gt: new Date() },
      },
    });

    if (!user) {
      return res
        .status(400)
        .json({ status: "failed", message: "invalid or expired token" });
    }

    const hashPassword = await bcrypt.hash(newPassword, 10);
    await prisma.user.update({
      where: { id: user.id },
      data: {
        password: hashPassword,
        resetToken: null,
        resetTokenExpiry: null,
      },
    });

    res.status(200).json({
      status: "success",
      message: "Password changed successfully! You can now log in.",
    });
  } catch (err: any) {
    return res.status(500).json({ status: "failed", message: err.message });
  }
};

export default {
  authLogin,
  authRegister,
  approveOrganization,
  retryApprovalSms,
  getMe,
  forgotPassword,
  resetPassword,
};
