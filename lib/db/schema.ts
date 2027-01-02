import { sql } from "drizzle-orm"
import { boolean, check, date, foreignKey, index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core"

export const RENTAL_STATUS_VALUES = [
  "Pending Approval",
  "Approved",
  "Ready for Pickup",
  "Ongoing",
  "Overdue",
  "Returned",
  "Clearance",
  "Completed",
  "Declined",
  "Cancelled",
] as const

export const RETURN_CONDITION_VALUES = ["Good", "Minor Wear", "Damaged", "Incomplete"] as const

export const userProfiles = pgTable("user_profiles", {
  userId: text("user_id").primaryKey(),
  accountType: text("account_type", { enum: ["individual", "owner"] }).notNull(),
  phone: text("phone").notNull(),
  address: text("address"),
  storeName: text("store_name"),
  storeAddress: text("store_address"),
  storeDescription: text("store_description"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  check("user_profiles_account_type_check", sql`${table.accountType} IN ('individual', 'owner')`),
])

export const rentalRequests = pgTable("rental_requests", {
  id: text("id").primaryKey(),
  renterUserId: text("renter_user_id").notNull(),
  ownerUserId: text("owner_user_id").notNull(),
  itemId: text("item_id").notNull(),
  unitId: text("unit_id"),
  cleaningRequired: boolean("cleaning_required").notNull().default(false),
  itemName: text("item_name").notNull(),
  storeName: text("store_name").notNull(),
  customerName: text("customer_name").notNull(),
  startDate: date("start_date", { mode: "string" }).notNull(),
  endDate: date("end_date", { mode: "string" }).notNull(),
  status: text("status", { enum: RENTAL_STATUS_VALUES }).notNull().default("Pending Approval"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  approvedByUserId: text("approved_by_user_id"),
  readyForPickupAt: timestamp("ready_for_pickup_at", { withTimezone: true }),
  readyByUserId: text("ready_by_user_id"),
  pickedUpAt: timestamp("picked_up_at", { withTimezone: true }),
  pickedUpByUserId: text("picked_up_by_user_id"),
  returnDeadline: timestamp("return_deadline", { withTimezone: true }),
  returnedAt: timestamp("returned_at", { withTimezone: true }),
  returnedByUserId: text("returned_by_user_id"),
  overdueRecordedAt: timestamp("overdue_recorded_at", { withTimezone: true }),
  returnCondition: text("return_condition", { enum: RETURN_CONDITION_VALUES }),
  componentsComplete: boolean("components_complete"),
  missingComponents: text("missing_components"),
  damageDescription: text("damage_description"),
  inspectionNotes: text("inspection_notes"),
  rentableAfterInspection: boolean("rentable_after_inspection"),
  inspectedAt: timestamp("inspected_at", { withTimezone: true }),
  inspectedByUserId: text("inspected_by_user_id"),
  clearedAt: timestamp("cleared_at", { withTimezone: true }),
  clearedByUserId: text("cleared_by_user_id"),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  cancelledByUserId: text("cancelled_by_user_id"),
  cancelledByRole: text("cancelled_by_role", { enum: ["renter", "owner"] }),
  cancellationReason: text("cancellation_reason"),
  ownerArchivedAt: timestamp("owner_archived_at", { withTimezone: true }),
  ownerDeletedAt: timestamp("owner_deleted_at", { withTimezone: true }),
  renterChatArchivedAt: timestamp("renter_chat_archived_at", { withTimezone: true }),
}, (table) => [
  index("rental_requests_owner_user_id_idx").on(table.ownerUserId),
  index("rental_requests_renter_user_id_idx").on(table.renterUserId),
  index("rental_requests_item_id_dates_idx").on(table.itemId, table.startDate, table.endDate),
  index("rental_requests_status_dates_idx").on(table.status, table.startDate, table.endDate),
  index("rental_requests_status_deadline_idx").on(table.status, table.returnDeadline),
  index("rental_requests_item_id_status_idx").on(table.itemId, table.status),
  check(
    "rental_requests_status_check",
    sql`${table.status} IN ('Pending Approval', 'Approved', 'Ready for Pickup', 'Ongoing', 'Overdue', 'Returned', 'Clearance', 'Completed', 'Declined', 'Cancelled')`,
  ),
  check("rental_requests_dates_valid", sql`${table.endDate} >= ${table.startDate}`),
  check(
    "rental_requests_return_condition_check",
    sql`${table.returnCondition} IS NULL OR ${table.returnCondition} IN ('Good', 'Minor Wear', 'Damaged', 'Incomplete')`,
  ),
  check("rental_requests_cancelled_by_role_check", sql`${table.cancelledByRole} IS NULL OR ${table.cancelledByRole} IN ('renter', 'owner')`),
])

export const rentalStatusHistory = pgTable("rental_status_history", {
  id: text("id").primaryKey(),
  requestId: text("request_id").notNull(),
  fromStatus: text("from_status"),
  toStatus: text("to_status").notNull(),
  changedByUserId: text("changed_by_user_id"),
  changedByRole: text("changed_by_role", { enum: ["renter", "owner", "system"] }).notNull().default("system"),
  note: text("note"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("rental_status_history_request_id_created_at_idx").on(table.requestId, table.createdAt),
  foreignKey({
    columns: [table.requestId],
    foreignColumns: [rentalRequests.id],
    name: "rental_status_history_request_id_fkey",
  }).onDelete("restrict"),
  check("rental_status_history_role_check", sql`${table.changedByRole} IN ('renter', 'owner', 'system')`),
])

export const rentalMessages = pgTable("rental_messages", {
  id: text("id").primaryKey(),
  requestId: text("request_id").notNull(),
  senderUserId: text("sender_user_id").notNull(),
  senderName: text("sender_name").notNull(),
  senderRole: text("sender_role", { enum: ["renter", "owner"] }).notNull(),
  body: text("body").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("rental_messages_request_id_created_at_idx").on(table.requestId, table.createdAt),
  foreignKey({
    columns: [table.requestId],
    foreignColumns: [rentalRequests.id],
    name: "rental_messages_request_id_fkey",
  }).onDelete("restrict"),
  check("rental_messages_sender_role_check", sql`${table.senderRole} IN ('renter', 'owner')`),
])

export const storeItems = pgTable("store_items", {
  id: text("id").primaryKey(),
  ownerUserId: text("owner_user_id").notNull(),
  name: text("name").notNull(),
  description: text("description").notNull(),
  category: text("category").notNull(),
  storeName: text("store_name").notNull(),
  storeLocation: text("store_location").notNull(),
  storeOwnerName: text("store_owner_name").notNull(),
  imagePathname: text("image_pathname").notNull(),
  videoPathname: text("video_pathname"),
  pricePerDay: integer("price_per_day").notNull(),
  inventoryCount: integer("inventory_count").notNull().default(1),
  damagedCount: integer("damaged_count").notNull().default(0),
  availability: text("availability", { enum: ["Available", "Unavailable"] }).notNull().default("Available"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("store_items_owner_user_id_idx").on(table.ownerUserId),
  check("store_items_inventory_count_check", sql`${table.inventoryCount} BETWEEN 0 AND 1000`),
  check("store_items_price_per_day_check", sql`${table.pricePerDay} BETWEEN 50 AND 1000000`),
  check("store_items_availability_check", sql`${table.availability} IN ('Available', 'Unavailable')`),
  check("store_items_damaged_count_check", sql`${table.damagedCount} >= 0 AND ${table.damagedCount} <= ${table.inventoryCount}`),
])

export const rentalReviews = pgTable("rental_reviews", {
  id: text("id").primaryKey(),
  requestId: text("request_id").notNull(),
  itemId: text("item_id").notNull(),
  reviewerUserId: text("reviewer_user_id").notNull(),
  reviewerName: text("reviewer_name").notNull(),
  targetUserId: text("target_user_id"),
  reviewType: text("review_type", { enum: ["item", "renter"] }).notNull(),
  rating: integer("rating").notNull(),
  comment: text("comment").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("rental_reviews_request_id_idx").on(table.requestId),
  uniqueIndex("rental_reviews_one_per_reviewer_idx").on(table.requestId, table.reviewerUserId, table.reviewType),
  foreignKey({
    columns: [table.requestId],
    foreignColumns: [rentalRequests.id],
    name: "rental_reviews_request_id_fkey",
  }).onDelete("restrict"),
  check("rental_reviews_rating_check", sql`${table.rating} BETWEEN 1 AND 5`),
  check("rental_reviews_review_type_check", sql`${table.reviewType} IN ('item', 'renter')`),
])

export const notifications = pgTable("notifications", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  type: text("type", {
    enum: ["rental_due", "message", "rental_completed", "rental_request", "rental_status"],
  }).notNull(),
  title: text("title").notNull(),
  message: text("message").notNull(),
  relatedRequestId: text("related_request_id"),
  read: boolean("read").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("notifications_user_id_created_at_idx").on(table.userId, table.createdAt),
  check("notifications_type_check", sql`${table.type} IN ('rental_due', 'message', 'rental_completed', 'rental_request', 'rental_status')`),
])

export const INVENTORY_CONFLICT_STATUS_VALUES = ["active", "resolved"] as const

export const inventoryConflicts = pgTable("inventory_conflicts", {
  id: text("id").primaryKey(),
  ownerUserId: text("owner_user_id").notNull(),
  itemId: text("item_id").notNull(),
  reservationId: text("reservation_id").notNull(),
  status: text("status", { enum: INVENTORY_CONFLICT_STATUS_VALUES }).notNull().default("active"),
  requiredUnits: integer("required_units").notNull(),
  availableUnits: integer("available_units").notNull(),
  notificationId: text("notification_id"),
  firstDetectedAt: timestamp("first_detected_at", { withTimezone: true }).notNull().defaultNow(),
  lastDetectedAt: timestamp("last_detected_at", { withTimezone: true }).notNull().defaultNow(),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
}, (table) => [
  index("inventory_conflicts_item_id_status_idx").on(table.itemId, table.status),
  index("inventory_conflicts_reservation_id_status_idx").on(table.reservationId, table.status),
  check("inventory_conflicts_status_check", sql`${table.status} IN ('active', 'resolved')`),
  check("inventory_conflicts_units_check", sql`${table.requiredUnits} >= 0 AND ${table.availableUnits} >= 0`),
])

export const INVENTORY_ADJUSTMENT_KINDS = ["damage_report", "clearance_damage", "repair"] as const

export const inventoryAdjustments = pgTable("inventory_adjustments", {
  id: text("id").primaryKey(),
  itemId: text("item_id").notNull(),
  ownerUserId: text("owner_user_id").notNull(),
  kind: text("kind", { enum: INVENTORY_ADJUSTMENT_KINDS }).notNull(),
  previousDamagedCount: integer("previous_damaged_count").notNull(),
  newDamagedCount: integer("new_damaged_count").notNull(),
  previousInventoryCount: integer("previous_inventory_count").notNull(),
  newInventoryCount: integer("new_inventory_count").notNull(),
  reason: text("reason").notNull(),
  reportedByUserId: text("reported_by_user_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("inventory_adjustments_item_id_created_at_idx").on(table.itemId, table.createdAt),
  index("inventory_adjustments_owner_user_id_created_at_idx").on(table.ownerUserId, table.createdAt),
  check("inventory_adjustments_kind_check", sql`${table.kind} IN ('damage_report', 'clearance_damage', 'repair')`),
  check(
    "inventory_adjustments_counts_check",
    sql`${table.previousDamagedCount} >= 0
      AND ${table.previousInventoryCount} >= 0
      AND ${table.newDamagedCount} >= 0
      AND ${table.newInventoryCount} >= 0
      AND (
        (${table.kind} = 'repair' AND ${table.newDamagedCount} <= ${table.previousDamagedCount} AND ${table.newInventoryCount} <= ${table.previousInventoryCount})
        OR (${table.kind} <> 'repair' AND ${table.newDamagedCount} >= ${table.previousDamagedCount} AND ${table.newInventoryCount} = ${table.previousInventoryCount})
      )`,
  ),
])

export const DRESS_UNIT_STATUSES = ["available", "held", "damaged", "cleaning", "retired"] as const
export const dressUnits = pgTable("dress_units", {
  id: text("id").primaryKey().default(sql`gen_random_uuid()::text`),
  itemId: text("item_id").notNull().references(() => storeItems.id, { onDelete: "cascade" }),
  code: text("code").notNull().unique().default(sql`'D-' || nextval('dress_unit_code_seq')::text`),
  status: text("status", { enum: DRESS_UNIT_STATUSES }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("dress_units_item_status_idx").on(table.itemId, table.status),
  uniqueIndex("dress_units_id_item_unique").on(table.id, table.itemId),
  check("dress_units_status_check", sql`${table.status} IN ('available','held','damaged','cleaning','retired')`),
])

export const dressUnitEvents = pgTable("dress_unit_events", {
  id: text("id").primaryKey().default(sql`gen_random_uuid()::text`),
  unitId: text("unit_id").notNull().references(() => dressUnits.id, { onDelete: "cascade" }),
  actorUserId: text("actor_user_id"),
  requestId: text("request_id"),
  action: text("action").notNull(),
  reason: text("reason").notNull(),
  fromStatus: text("from_status", { enum: DRESS_UNIT_STATUSES }),
  toStatus: text("to_status", { enum: DRESS_UNIT_STATUSES }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("dress_unit_events_unit_date_idx").on(table.unitId, table.createdAt)])
