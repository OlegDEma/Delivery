import { z } from 'zod';
import {
  countrySchema,
  directionSchema,
  shipmentTypeSchema,
  payerSchema,
  paymentMethodSchema,
  collectionMethodSchema,
  deliveryMethodSchema,
  parcelStatusSchema,
  moneySchema,
  weightSchema,
  dimensionSchema,
  phoneSchema,
  uuidSchema,
  optionalUuidSchema,
  text,
} from './common';

/** One place inside a parcel (weight + optional dimensions). */
export const placeInputSchema = z.object({
  id: uuidSchema.optional(),
  placeNumber: z.number().int().min(1).max(100).optional(),
  weight: weightSchema.optional(),
  length: dimensionSchema.optional().nullable(),
  width: dimensionSchema.optional().nullable(),
  height: dimensionSchema.optional().nullable(),
  volume: z.number().finite().nonnegative().optional().nullable(),
  volumetricWeight: z.number().finite().nonnegative().optional().nullable(),
  needsPackaging: z.boolean().optional(),
  /** ТЗ docx 19.11.26: «Опис місця» — як виглядає місце (синя сумка, білий пакет тощо). */
  description: z.string().trim().max(100).optional().nullable(),
});

/**
 * Address override payload — when worker edits inline fields on /parcels/new
 * we update (or create) the linked ClientAddress so it always reflects the
 * latest data the worker confirmed. Per ТЗ: «завжди зберігаємо і оновлюємо
 * останній адрес».
 */
export const addressOverrideSchema = z.object({
  country: countrySchema.nullish(),
  deliveryMethod: deliveryMethodSchema.optional(),
  postalCode: z.string().trim().max(20).optional().nullable(),
  city: z.string().trim().max(200).optional().nullable(),
  street: z.string().trim().max(200).optional().nullable(),
  building: z.string().trim().max(50).optional().nullable(),
  landmark: z.string().trim().max(300).optional().nullable(),
  npWarehouseNum: z.string().trim().max(50).optional().nullable(),
  pickupPointText: z.string().trim().max(500).optional().nullable(),
});

/** Staff POST /api/parcels */
export const createParcelSchema = z.object({
  senderId: uuidSchema,
  senderAddressId: uuidSchema.nullish(),
  senderAddress: addressOverrideSchema.optional(),
  /** Inline phone edit — per ТЗ: «лише номер телефону». Updates client.phone. */
  senderPhoneOverride: phoneSchema.optional(),
  receiverId: uuidSchema,
  receiverAddressId: uuidSchema.nullish(),
  receiverAddress: addressOverrideSchema.optional(),
  receiverPhoneOverride: phoneSchema.optional(),
  direction: directionSchema,
  shipmentType: shipmentTypeSchema.optional(),
  description: z.string().trim().max(500).optional().nullable(),
  declaredValue: moneySchema.optional().nullable(),
  declaredValueCurrency: z.enum(['EUR', 'UAH']).optional(),
  insurance: z.boolean().optional(),
  insuranceCost: moneySchema.optional().nullable(),
  payer: payerSchema.optional(),
  paymentMethod: paymentMethodSchema.optional(),
  paymentInUkraine: z.boolean().optional(),
  needsPackaging: z.boolean().optional(),
  /** ТЗ docx 01.07.26: opt-in «Доставка до порога будинку». */
  doorstepDelivery: z.boolean().optional(),
  /** «Пакет» — money sender transfers to receiver. Optional. */
  parcelMoneyAmount: moneySchema.optional().nullable(),
  /** ТЗ docx 04.11.26 (п.5): «Доплата за НП» (EUR). */
  npSurcharge: moneySchema.optional().nullable(),
  sendInvoice: z.boolean().optional(),
  /** Phone of the payer to send invoice SMS to (defaults to payer's stored phone). */
  invoicePhone: phoneSchema.optional(),
  places: z.array(placeInputSchema).min(1, 'Додайте хоча б одне місце').max(20),
  tripId: uuidSchema.optional().nullable(),
  collectionMethod: collectionMethodSchema.optional().nullable(),
  collectionPointId: optionalUuidSchema,
  collectionDate: z.string().optional().nullable(),
  collectionAddress: z.string().trim().max(300).optional().nullable(),
  /** Per ТЗ: при courier_pickup — true якщо 2+ посилок з цієї локації. */
  isMultiParcelPickup: z.boolean().optional().nullable(),
  /** ТЗ docx 08.10.26: ТТН з паперової декларації НП (UA→EU), введений/відсканований Працівником. */
  npTtn: z.string().trim().max(50).optional().nullable(),
  /** ТЗ docx 19.11.26: «Примітка» з форми створення (стає нотаткою посилки). */
  note: z.string().trim().max(500).optional().nullable(),
});

/** Client portal POST /api/client-portal/orders */
/**
 * ТЗ docx 03.10.26 (п.2): єдине, що Клієнт може змінити у вже створеній
 * посилці — номер ТТН. Окрема вузька схема, щоб через цей роут не можна було
 * підмінити вартість, статус чи сторони.
 */
export const clientParcelPatchSchema = z.object({
  npTtn: z.string().trim().max(50).optional().nullable(),
});

export const clientOrderSchema = z.object({
  direction: directionSchema.optional(),
  shipmentType: shipmentTypeSchema.optional(),
  description: z.string().trim().max(500).optional().nullable(),
  declaredValue: moneySchema.optional().nullable(),
  /**
   * Аудит 01.10.26: форма клієнта з 21.09 надсилає валюту (для UA→EU — «грн»),
   * але схема її не приймала — Zod молча відкидав ключ, і гривні вважались євро
   * (страхування 3% від «1000 EUR» замість 1000 грн). Приймаємо явно.
   */
  declaredValueCurrency: z.enum(['EUR', 'UAH']).optional(),
  /** ТЗ docx 03.10.26 (п.2): номер ТТН Нової пошти, введений Клієнтом. */
  npTtn: z.string().trim().max(50).optional().nullable(),
  /** Insurance opt-in checkbox (per ТЗ). */
  insurance: z.boolean().optional(),
  /** ТЗ docx 23.12.26 (п.3): галочку «Страхування», ввімкнену автоматично, знято. */
  insuranceDeclined: z.boolean().optional(),
  /** Packaging opt-in checkbox (per ТЗ). */
  needsPackaging: z.boolean().optional(),
  /** ТЗ docx 01.07.26: opt-in «Доставка до порога будинку» (клієнт теж бачить). */
  doorstepDelivery: z.boolean().optional(),
  /** «Пакет» — money sender transfers to receiver. Optional. */
  parcelMoneyAmount: moneySchema.optional().nullable(),
  payer: payerSchema.optional(),
  paymentMethod: paymentMethodSchema.optional(),
  paymentInUkraine: z.boolean().optional(),
  // Sender address (client is always the sender — enforced in route)
  senderCity: text(100).optional(),
  senderStreet: z.string().trim().max(300).optional().nullable(),
  /** Перевірка 22.09.26: Будинок + Орієнтир відправника — клієнт вводить їх у блоці
   *  «Виклик курʼєра», а зберігаємо в адресі відправника (як у Працівника). */
  senderBuilding: z.string().trim().max(50).optional().nullable(),
  senderLandmark: z.string().trim().max(300).optional().nullable(),
  /** Індекс (поштовий код) відправника — ТЗ §5b. */
  senderPostalCode: z.string().trim().max(20).optional().nullable(),
  senderCountry: countrySchema.optional().nullable(),
  /** ТЗ docx 10.12.26 (Різне, п.1): номер Відправника з форми Клієнта (раніше відкидався). */
  senderPhone: z.string().trim().max(32).optional(),
  senderFirstName: z.string().trim().max(100).optional(),
  senderLastName: z.string().trim().max(100).optional(),
  /** По батькові відправника — уніфікація форми зі staff (ТЗ §4). */
  senderMiddleName: z.string().trim().max(100).optional().nullable(),
  // Receiver
  receiverPhone: phoneSchema,
  receiverFirstName: text(100),
  receiverLastName: text(100),
  /** По батькові отримувача — уніфікація форми зі staff (ТЗ §4). */
  receiverMiddleName: z.string().trim().max(100).optional().nullable(),
  receiverCity: text(100).optional(),
  receiverStreet: z.string().trim().max(300).optional().nullable(),
  /** Будинок + Орієнтир Отримувача — ТЗ docx 20.06.26 §19 (як у Працівника). */
  receiverBuilding: z.string().trim().max(50).optional().nullable(),
  receiverLandmark: z.string().trim().max(300).optional().nullable(),
  /** Індекс (поштовий код) отримувача — ТЗ §4. */
  receiverPostalCode: z.string().trim().max(20).optional().nullable(),
  receiverCountry: countrySchema.optional().nullable(),
  receiverNpWarehouse: z.string().trim().max(50).optional().nullable(),
  /** Назва обраного «Пункту видачі» — ТЗ §4. */
  receiverPickupPointText: z.string().trim().max(500).optional().nullable(),
  receiverDeliveryMethod: deliveryMethodSchema.optional(),
  // Places
  places: z.array(placeInputSchema).min(1).max(20),
  // Collection
  collectionMethod: collectionMethodSchema.optional().nullable(),
  collectionPointId: optionalUuidSchema,
  collectionDate: z.string().optional().nullable(),
  collectionAddress: z.string().trim().max(300).optional().nullable(),
});

/** PATCH /api/parcels/[id] — status + fields + places. All optional. */
export const updateParcelSchema = z.object({
  status: parcelStatusSchema.optional(),
  statusNote: z.string().trim().max(500).optional().nullable(),
  location: z.string().trim().max(200).optional().nullable(),
  npTtn: z.string().trim().max(50).optional().nullable(),
  tripId: uuidSchema.optional().nullable(),
  assignedCourierId: uuidSchema.optional().nullable(),
  isPaid: z.boolean().optional(),
  estimatedDeliveryStart: z.string().optional().nullable(),
  estimatedDeliveryEnd: z.string().optional().nullable(),
  shortNumber: z.number().int().min(0).max(10000).optional().nullable(),
  description: z.string().trim().max(500).optional().nullable(),
  declaredValue: moneySchema.optional().nullable(),
  /** Insurance opt-in checkbox state (per ТЗ — editable post-creation). */
  insuranceApplied: z.boolean().optional(),
  needsPackaging: z.boolean().optional(),
  /** ТЗ docx 01.07.26: opt-in «Доставка до порога будинку» (редаговний). */
  doorstepDelivery: z.boolean().optional(),
  /** «Пакет» — money sender transfers. Setting to 0/null clears the option. */
  parcelMoneyAmount: moneySchema.optional().nullable(),
  /** ТЗ docx 04.11.26 (п.5): «Доплата за НП» (EUR); 0/null — без доплати. */
  npSurcharge: moneySchema.optional().nullable(),
  /**
   * ТЗ docx 10.12.26 (п.7): «Перерахувати за чинним тарифом» — вартість посилки фіксується
   * на момент оформлення; після зміни тарифу Працівник може перерахувати її явно.
   */
  recalculate: z.boolean().optional(),
  payer: payerSchema.optional(),
  paymentMethod: paymentMethodSchema.optional(),
  paymentInUkraine: z.boolean().optional(),
  shipmentType: shipmentTypeSchema.optional(),
  collectionMethod: collectionMethodSchema.nullable().optional(),
  collectionPointId: optionalUuidSchema,
  collectionDate: z.string().nullable().optional(),
  collectionAddress: z.string().trim().max(300).nullable().optional(),
  /** ТЗ docx 02.07.26 (D2): при зміні міста/адреси прив'язуємо посилку до
      НОВОГО запису адреси клієнта (створеного окремо). */
  senderAddressId: optionalUuidSchema,
  receiverAddressId: optionalUuidSchema,
  /** ТЗ docx 15.07.26 (п.1): resolve-to-owner — перелінк посилки на власника
      номера, коли введений телефон належить іншому запису Client. */
  senderId: optionalUuidSchema,
  receiverId: optionalUuidSchema,
  /** Per ТЗ-docx 03.06.2026: «всі поля редаговані» — multi-parcel answer
      теж має оновлюватись при редагуванні (раніше брали лише з створення). */
  isMultiParcelPickup: z.boolean().nullable().optional(),
  routeTaskStatus: z.string().trim().max(50).nullable().optional(),
  routeTaskFailReason: z.string().trim().max(500).nullable().optional(),
  routeTaskReschedDate: z.string().nullable().optional(),
  places: z.array(placeInputSchema).max(20).optional(),
});

/** POST /api/parcels/calculate — cost calculator endpoint. */
export const calculateCostSchema = z.object({
  direction: directionSchema,
  country: countrySchema.refine(c => c !== 'UA', {
    message: 'Ціноутворення задано для європейських країн — UA не підтримується',
  }),
  actualWeight: weightSchema.optional(),
  volumetricWeight: weightSchema.optional(),
  declaredValue: moneySchema.optional(),
  /** Currency of declaredValue — EUR (default) or UAH. */
  declaredValueCurrency: z.enum(['EUR', 'UAH']).optional(),
  /** Insurance opt-in checkbox state — drives whether insurance is added. */
  insurance: z.boolean().optional(),
  /** ТЗ docx 23.12.26 (п.3): галочку «Страхування», ввімкнену автоматично, знято. */
  insuranceDeclined: z.boolean().optional(),
  needsPackaging: z.boolean().optional(),
  /** ТЗ docx 01.07.26: чекбокс «Доставка до порога будинку» у калькуляторі. */
  isDoorstepDelivery: z.boolean().optional(),
  isAddressDelivery: z.boolean().optional(),
  /** Parcel handed over at a pickup point (EU→UA). */
  isPickupPoint: z.boolean().optional(),
  /** Sender обрав «Виклик кур'єра» (collection method = courier_pickup). */
  isCourierPickup: z.boolean().optional(),
  /** При courier_pickup — оператор обрав «2+ посилок з цієї локації». */
  isMultiParcelPickup: z.boolean().optional(),
  /** Detection: client одночасно і відправляє в UA, і отримує з UA. */
  isBothDirections: z.boolean().optional(),
  /** «Пакет» — amount of cash sender transfers. */
  parcelMoneyAmount: moneySchema.optional(),
  /** ТЗ docx 04.11.26 (п.5): «Доплата за НП» (EUR). */
  npSurcharge: moneySchema.optional(),
  /** Населений пункт Отримувача — для Львів-винятку §49/§50. */
  receiverCity: z.string().trim().max(200).optional().nullable(),
});

/** POST /api/parcels/[id]/payment */
export const acceptPaymentSchema = z.object({
  amount: z.number().finite().positive('Сума має бути більше 0').max(1_000_000),
  paymentMethod: paymentMethodSchema,
  currency: z.enum(['EUR', 'UAH']),
  description: z.string().trim().max(500).optional().nullable(),
});

/** POST /api/parcels/bulk-paid */
export const bulkPaidSchema = z.object({
  parcelIds: z.array(uuidSchema).min(1).max(500),
  isPaid: z.boolean(),
});
