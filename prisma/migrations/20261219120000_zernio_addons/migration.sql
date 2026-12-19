-- Paid extra social accounts: one row per Razorpay subscription bought for a business
CREATE TABLE "saas_zernio_addons" (
    "id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "subscription_id" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "price_inr" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "current_period_end" TIMESTAMP(3),
    "cancel_at_period_end" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "saas_zernio_addons_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "saas_zernio_addons_subscription_id_key" ON "saas_zernio_addons"("subscription_id");
CREATE INDEX "saas_zernio_addons_workspace_id_idx" ON "saas_zernio_addons"("workspace_id");
ALTER TABLE "saas_zernio_addons" ADD CONSTRAINT "saas_zernio_addons_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "saas_workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
