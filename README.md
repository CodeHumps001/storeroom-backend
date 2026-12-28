# Storeroom Backend API

A multi-tenant SaaS POS and inventory management system built for Ghanaian SMEs. Storeroom helps shop owners manage products, track sales, generate receipts, and monitor business performance — all from one platform.

---

## Tech Stack

- **Runtime:** Node.js + TypeScript
- **Framework:** Express.js
- **Database:** PostgreSQL (Supabase)
- **ORM:** Prisma
- **Authentication:** JWT + bcrypt
- **File Storage:** Cloudinary
- **Payments:** Paystack
- **Email:** Nodemailer + Mailtrap
- **PDF Generation:** PDFKit
- **Deployment:** Railway

---

## Features

### Authentication & Security

- Organization + Owner registration in a single request
- JWT-based authentication with role-based access control
- Password reset via email with secure token hashing
- Staff invitation system with temporary credentials
- Helmet, CORS, and rate limiting protection

### Multi-tenant Architecture

- Every query scoped to `organizationId` from JWT — never trusted from client
- Two roles: **Owner** (full access) and **Cashier** (sales only)
- Feature gating — PRO features locked behind active subscription
- Authenticated Socket.IO updates refresh sales, inventory, and KPI views without polling

### Inventory Management

- Full product CRUD with image uploads via Cloudinary
- Category management
- Barcode support for fast product lookup
- Stock tracking with low stock alerts
- Optional staff profile images for faster team identification in admin views

### POS & Sales

- Multi-item sales with real-time stock validation
- Price snapshot at time of sale — immune to future price changes
- Database transactions — all or nothing
- PDF receipt generation with payment breakdown

### Reports & Accounting

- Sales summary with date range filtering
- Top selling products
- Stock value report
- Low stock alerts
- Profit calculation per sale

### Payments

- Paystack payment initialization
- Webhook handling with HMAC SHA-512 signature verification
- Automatic organization upgrade on successful payment
- 30-day subscription management

### System Notifications

- Web Push notifications are delivered through the registered service worker, including when the app is closed
- Users must enable notifications in the app and allow the browser permission prompt
- The backend requires VAPID credentials; production must use HTTPS and a supported Push API browser

---

## API Endpoints

### Auth

| Method | Endpoint                     | Access    |
| ------ | ---------------------------- | --------- |
| POST   | /api/v1/auth/register        | Public    |
| POST   | /api/v1/auth/login           | Public    |
| GET    | /api/v1/auth/me              | Protected |
| POST   | /api/v1/auth/forgot-password | Public    |
| POST   | /api/v1/auth/reset-password  | Public    |

### Products

| Method | Endpoint                          | Access    |
| ------ | --------------------------------- | --------- |
| POST   | /api/v1/products                  | Owner     |
| GET    | /api/v1/products                  | Protected |
| GET    | /api/v1/products/:id              | Protected |
| PATCH  | /api/v1/products/:id              | Owner     |
| DELETE | /api/v1/products/:id              | Owner     |
| GET    | /api/v1/products/barcode/:barcode | Protected |

### Categories

| Method | Endpoint               | Access    |
| ------ | ---------------------- | --------- |
| POST   | /api/v1/categories     | Owner     |
| GET    | /api/v1/categories     | Protected |
| DELETE | /api/v1/categories/:id | Owner     |

### Sales

| Method | Endpoint                  | Access    |
| ------ | ------------------------- | --------- |
| POST   | /api/v1/sales             | Protected |
| GET    | /api/v1/sales             | Protected |
| GET    | /api/v1/sales/:id         | Protected |
| GET    | /api/v1/sales/:id/receipt | Protected |

### Notifications

| Method | Endpoint                                      | Access    |
| ------ | --------------------------------------------- | --------- |
| GET    | /api/v1/notifications                        | Protected |
| GET    | /api/v1/notifications/push/vapid-public-key   | Protected |
| POST   | /api/v1/notifications/push/subscriptions     | Protected |
| DELETE | /api/v1/notifications/push/subscriptions     | Protected |

Authenticated Socket.IO clients receive `business:update` events after sales,
inventory, credit, product, and branch changes. Clients fetch current data
through the existing branch-scoped API. Verified Super Admin sockets also join
a separate platform room and receive payload-free `platform:update` refresh
hints when organization signup, subscription, plan configuration, branch,
product, sale, or stock data changes. The server schedules a refresh at upcoming
trial/subscription expiry times so time-based platform KPIs update without a
new database write.

### Reports

| Method | Endpoint                     | Access      |
| ------ | ---------------------------- | ----------- |
| GET    | /api/v1/reports/summary      | Owner + PRO |
| GET    | /api/v1/reports/top-products | Owner + PRO |
| GET    | /api/v1/reports/stock-value  | Owner + PRO |
| GET    | /api/v1/reports/low-stock    | Owner + PRO |

### AI Insights

| Method | Endpoint             | Access                 |
| ------ | -------------------- | ---------------------- |
| POST   | /api/v1/insights/ask | Owner + Branch Manager |

The authenticated backend derives the organization from the JWT, validates the
active branch scope, calculates sales comparisons, best sellers, stock alerts,
and outstanding credit, then sends only those metrics and the question to the
private Python AI service. Configure `AI_SERVICE_URL` (for local development,
`http://127.0.0.1:8000`) and `AI_SERVICE_API_KEY` in this backend's environment.
Use the same private token for `AI_SERVICE_API_KEY` in `storeroom-ai/.env`.
Never expose the internal token or database credentials to the browser or model.

### Staff

| Method | Endpoint                   | Access |
| ------ | -------------------------- | ------ |
| POST   | /api/v1/staff              | Owner  |
| GET    | /api/v1/staff              | Protected |
| PUT    | /api/v1/staff/:id/avatar   | Owner  |

Profile images accept JPEG, PNG, or WebP up to 5 MB and are stored in Cloudinary.

### Payments

| Method | Endpoint                    | Access   |
| ------ | --------------------------- | -------- |
| POST   | /api/v1/payments/initialize | Owner    |
| POST   | /api/v1/payments/webhook    | Paystack |

---

## Environment Variables

```env
DATABASE_URL=
JWT_SECRET=
EXPIRED_TIME=
MAIL_HOST=
MAIL_PORT=
MAIL_USER=
MAIL_PASS=
PAYSTACK_SECRET_KEY=
CLOUDINARY_CLOUD_NAME=
CLOUDINARY_API_KEY=
CLOUDINARY_API_SECRET=
FRONTEND_URL=
NODE_ENV=
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=mailto:admin@example.com
AI_SERVICE_URL=http://127.0.0.1:8000
AI_SERVICE_API_KEY=
```

Generate a VAPID key pair with `npx web-push generate-vapid-keys`, then store
the public key, private key, and a valid `mailto:` or HTTPS subject in the
backend deployment's secret environment settings. Do not commit the private
key. Push delivery stays disabled until all three values are configured.

````

---

## Getting Started

```bash
# Install dependencies
npm install

# Generate Prisma client
npx prisma generate

# Run migrations
npx prisma migrate dev

# Start development server
npm run dev

# Build for production
npm run build

# Start production server
npm start
```

---

## Architecture Decisions

- **`organizationId` is always read from the JWT** — never trusted from the client. This is the core multi-tenant security rule enforced on every query.
- **Database transactions** — sale creation, stock decrement, and sale item creation happen atomically. One failure rolls everything back.
- **Price snapshots** — `priceAtSale` is recorded at the time of sale. Future product price changes never affect historical sales data.
- **Webhook signature verification** — all Paystack webhooks are verified using HMAC SHA-512 before processing.

---

## Built By

**Yaw Fosu** — Co-founder & Developer, Velux Corporation (codeHumps)

> _Keep building the future._

```

```
````
