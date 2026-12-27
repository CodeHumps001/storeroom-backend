require("dotenv").config();

const bcrypt = require("bcrypt");
const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();

async function main() {
  const email = process.env.SUPER_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SUPER_ADMIN_PASSWORD;

  if (!email || !password || password.length < 12) {
    throw new Error(
      "Set SUPER_ADMIN_EMAIL and a SUPER_ADMIN_PASSWORD of at least 12 characters.",
    );
  }

  const existingUser = await prisma.user.findUnique({ where: { email } });
  if (existingUser) {
    throw new Error("That email already exists; refusing to change its role or password.");
  }

  const passwordHash = await bcrypt.hash(password, 12);
  await prisma.$transaction(async (tx) => {
    const platformOrganization = await tx.organization.upsert({
      where: { id: "platform" },
      create: {
        id: "platform",
        organizationName: "Storeroom Platform",
        organizationType: "OTHER",
        location: "Platform",
        contact: email,
      },
      update: {},
    });

    await tx.user.create({
      data: {
        name: "Platform Administrator",
        email,
        password: passwordHash,
        role: "SUPER_ADMIN",
        organizationId: platformOrganization.id,
        allBranchesAccess: true,
      },
    });
  });

  console.log(`Super Admin account provisioned for ${email}.`);
}

main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
