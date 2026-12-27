import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Filter, Image as ImageIcon, Minus, Plus, ReceiptText, RefreshCw, Search, ShoppingBag, ShoppingCart, Trash2, Utensils, X } from 'lucide-react';
import { ApiError, solicitarApi } from '../services/apiClient';
import { usePosDialogs } from './PosDialogs';
import { ClpInput, normalizeClpDigits } from './ClpInput';
import { printPosSale } from '../services/posPrinter';
import { Alert } from './Alert';
import { PosSnackbarAlert } from './PosSnackbarAlert';
import { playSaleSuccessSound } from '../utils/soundEffects';
import {
  asegurarModificadoresEnServidor,
  cargarBorradorVentaPos,
  cargarCobroPendientePos,
  cargarCatalogoPos,
  deduplicarModificadores,
  obtenerCatalogoBasePos,
  type StoredCatalog,
  guardarBorradorVentaPos,
  guardarCobroPendientePos,
  guardarCatalogoPos,
  eliminarCobroPendientePos,
  eliminarVentaOfflineDeColaPos,
  listarVentasOfflineEnColaPos,
  listarAnulacionesOfflinePos,
  marcarErrorVentaOfflineEnColaPos,
  marcarErrorAnulacionOfflinePos,
  guardarAnulacionOfflinePos,
  eliminarAnulacionOfflinePos,
  guardarVentaOfflineEnColaPos,
  guardarTrabajoImpresionPos,
  listarTrabajosImpresionPos,
  actualizarEstadoImpresionPos,
  type PosCatalog as Catalog,
  type PosPendingPaymentDraft,
  type PosSaleDraft,
  type PosOfflineOrder,
  type PosPrintJob,
} from '../services/posLocalStore';

type ConsumptionType = 'PARA_SERVIR' | 'PARA_LLEVAR';
type LegacyConsumptionType = ConsumptionType | 'CONSUMO';
type PaymentMethod = 'EFECTIVO' | 'TRANSBANK' | 'TRANSFERENCIA';
type ProteinChoice = 'CHURRASCO' | 'LOMO' | 'MECHADA' | 'POLLO' | 'HAMBURGUESA';
type Product = Catalog['products'][number];
interface CartModifier { modifier_id: number; modifier_name: string; price_at_sale: number; quantity_per_unit: number; }

interface CartLine { key: string; product_id: number; product_name: string; unit_price: number; quantity: number; notes: string; protein_choice?: ProteinChoice | ''; modifiers: CartModifier[]; }
interface Quote { uuid: string; shift_order_number: number; created_at: string; customer_name: string; consumption_type: LegacyConsumptionType; is_delivery: boolean; delivery_address: string; quote_token: string; valid_until: string; requires_confirmation: boolean; price_confirmation_accepted: boolean; offline_created?: boolean; items: PosPendingPaymentDraft['quote']['items']; subtotal: number; delivery_fee: number; total_amount: number; }
type QuoteResponse = Pick<Quote, 'quote_token' | 'valid_until' | 'requires_confirmation' | 'items' | 'subtotal' | 'is_delivery' | 'delivery_address' | 'delivery_fee' | 'total_amount'>;
interface Sale { uuid: string; shift_order_number: number; total_amount: number; payment_method: PaymentMethod | null; amount_paid: number | null; change_given: number | null; }
interface OrderHistoryModifier { modifier_name: string; price_at_sale: number; }
interface OrderHistoryLine { product_name: string; quantity: number; unit_price: number; notes: string; protein_choice: ProteinChoice | ''; modifiers: OrderHistoryModifier[]; line_total: number; }
interface OrderHistoryItem { uuid: string; shift_uuid: string; shift_order_number: number; created_at: string; customer_name: string; consumption_type: LegacyConsumptionType; is_delivery?: boolean; delivery_address?: string; payment_method: PaymentMethod | null; subtotal: number; delivery_fee: number; total_amount: number; amount_paid: number | null; change_given: number | null; status: 'COMPLETADA' | 'ANULADA'; cancellation_reason: string; offline_created: boolean; requires_review: boolean; review_reason: string; items: OrderHistoryLine[]; }
interface OrderHistory { orders: OrderHistoryItem[]; open_shift_uuid: string | null; }
interface CatalogDelta extends Catalog {
  removed?: { categories: number[]; products: number[]; modifiers: number[] };
}

const applyCatalogDelta = (current: Catalog, delta: CatalogDelta): Catalog => {
  const mergeById = <T extends { id: number }>(existing: T[], changed: T[], removed: number[]) => {
    const entries = new Map(existing.filter(item => !removed.includes(item.id)).map(item => [item.id, item]));
    changed.forEach(item => {
      const prior = entries.get(item.id);
      entries.set(item.id, prior ? { ...prior, ...item } : item);
    });
    return [...entries.values()];
  };
  const categories = mergeById(current.categories, delta.categories, delta.removed?.categories ?? [])
    .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
  const categoryOrder = new Map(categories.map((category, index) => [category.id, index]));
  const products = mergeById(current.products, delta.products, delta.removed?.products ?? [])
    .sort((a, b) => (categoryOrder.get(a.category_id) ?? Number.MAX_SAFE_INTEGER) - (categoryOrder.get(b.category_id) ?? Number.MAX_SAFE_INTEGER)
      || a.name.localeCompare(b.name, 'es-CL') || a.id - b.id);
  const rawModifiers = mergeById(current.modifiers, delta.modifiers, delta.removed?.modifiers ?? []);
  const modifiers = deduplicarModificadores(rawModifiers)
    .sort((a, b) => a.modifier_type.localeCompare(b.modifier_type) || a.name.localeCompare(b.name, 'es-CL') || a.id - b.id);
  return { generated_at: delta.generated_at, categories, products, modifiers };
};

const formatPrice = (amount: number) => new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 }).format(amount);
const normalizeText = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es-CL');
const acceptsProteinChoice = (product: Product | undefined, catalog: Catalog | null) => Boolean(product
  && catalog?.categories.find(category => category.id === product.category_id)?.slug === 'sandwiches'
  && normalizeText(`${product.description ?? ''} ${(product.ingredients ?? []).join(' ')}`).includes('proteina a eleccion')
  && !normalizeText(product.name).includes('vegetariano'));
const BASE_PRODUCT_IMAGES = new Map(obtenerCatalogoBasePos().products.map(product => [product.slug, product.image_url]));
const normalizeCashInput = normalizeClpDigits;
const parseCashInput = (value: string): number | null => {
  const digits = normalizeCashInput(value);
  if (!digits) return null;
  const amount = Number(digits);
  return Number.isSafeInteger(amount) ? amount : null;
};
const button = 'rounded-lg border border-white/10 px-3 py-2 text-sm text-gray-200 hover:bg-white/10 disabled:opacity-40';

export const PosSalesPanel = ({ shiftUuid, nextOrderNumber, onSale, onPendingPaymentChange, onQueueChange, onBeforeCreateSale, offlineMode = false, shiftSyncBlocked = false }: { shiftUuid: string; nextOrderNumber: number; onSale: (nextOrderNumber?: number, offlineCancellation?: { payment_method: PaymentMethod | null; total_amount: number }) => Promise<void>; onPendingPaymentChange: (pending: boolean) => void; onQueueChange: (pending: boolean) => void; onBeforeCreateSale: () => Promise<boolean>; offlineMode?: boolean; shiftSyncBlocked?: boolean }) => {
  const { confirm, prompt } = usePosDialogs();
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [orders, setOrders] = useState<OrderHistoryItem[]>([]);
  const [orderDetail, setOrderDetail] = useState<OrderHistoryItem | null>(null);
  const [offlineOrders, setOfflineOrders] = useState<PosOfflineOrder[]>([]);
  const [offlineCancellations, setOfflineCancellations] = useState<Awaited<ReturnType<typeof listarAnulacionesOfflinePos>>>([]);
  const [printJobs, setPrintJobs] = useState<PosPrintJob[]>([]);
  const [printingJobUuid, setPrintingJobUuid] = useState<string | null>(null);
  const [printNotice, setPrintNotice] = useState('');
  const [syncingOfflineOrders, setSyncingOfflineOrders] = useState(false);
  const syncInProgress = useRef(false);
  const [lines, setLines] = useState<CartLine[]>([]);
  const [customerName, setCustomerName] = useState('');
  const [consumptionType, setConsumptionType] = useState<ConsumptionType>('PARA_LLEVAR');
  const [isDelivery, setIsDelivery] = useState(false);
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [deliveryFeeInput, setDeliveryFeeInput] = useState('');
  const [quote, setQuote] = useState<Quote | null>(null);
  const [pendingPaymentStatus, setPendingPaymentStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [paymentReceivedPending, setPaymentReceivedPending] = useState(false);
  const [paymentConflictError, setPaymentConflictError] = useState<string | null>(null);
  const [preparedQuoteExpired, setPreparedQuoteExpired] = useState(false);
  const [paymentRecordWriteFailed, setPaymentRecordWriteFailed] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('EFECTIVO');
  const [amountReceived, setAmountReceived] = useState('');
  const [category, setCategory] = useState<number | 'all'>('all');
  const [productSearch, setProductSearch] = useState('');
  const productSearchRef = useRef<HTMLInputElement>(null);
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [draftLoadError, setDraftLoadError] = useState(false);
  const [draftLoadAttempt, setDraftLoadAttempt] = useState(0);
  const [draftSaveStatus, setDraftSaveStatus] = useState<'loading' | 'saving' | 'saved' | 'error'>('loading');
  const catalogSyncInProgress = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const draftWriteVersion = useRef(0);
  const paymentWriteVersion = useRef(0);
  const nextOrderNumberRef = useRef(nextOrderNumber);

  useEffect(() => {
    nextOrderNumberRef.current = nextOrderNumber;
  }, [nextOrderNumber]);

  useEffect(() => {
    if (!orderDetail) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOrderDetail(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [orderDetail]);

  useEffect(() => {
    onPendingPaymentChange(!draftLoaded || draftLoadError || quote !== null);
  }, [draftLoaded, draftLoadError, quote, onPendingPaymentChange]);

  useEffect(() => { onQueueChange(offlineOrders.length > 0 || offlineCancellations.length > 0); }, [offlineOrders, offlineCancellations, onQueueChange]);

  useEffect(() => {
    let active = true;
    void listarTrabajosImpresionPos().then(jobs => { if (active) setPrintJobs(jobs); }).catch(() => undefined);
    return () => { active = false; };
  }, [shiftUuid]);

  const currentDraft = (): Omit<PosSaleDraft, 'saved_at'> => ({
    shift_uuid: shiftUuid,
    customer_name: customerName,
    lines,
    consumption_type: consumptionType,
    payment_method: paymentMethod,
    is_delivery: consumptionType === 'PARA_LLEVAR' && isDelivery,
    delivery_address: consumptionType === 'PARA_LLEVAR' && isDelivery ? deliveryAddress.trim() : '',
    delivery_fee: consumptionType === 'PARA_LLEVAR' && isDelivery ? parseCashInput(deliveryFeeInput) ?? 0 : 0,
    amount_received: amountReceived,
  });

  useEffect(() => {
    let active = true;
    setDraftLoaded(false);
    setDraftLoadError(false);
    setDraftSaveStatus('loading');
    setPendingPaymentStatus('idle');
    setPaymentReceivedPending(false);
    setPaymentConflictError(null);
    setPreparedQuoteExpired(false);
    setPaymentRecordWriteFailed(false);
    void Promise.all([cargarBorradorVentaPos(shiftUuid), cargarCobroPendientePos(shiftUuid)])
      .then(([draft, pendingPayment]) => {
        if (!active) return;
        if (draft) {
          setLines(draft.lines);
          setCustomerName(draft.customer_name ?? '');

          setConsumptionType(draft.consumption_type === 'CONSUMO' ? 'PARA_LLEVAR' : draft.consumption_type);
          setPaymentMethod(draft.payment_method ?? 'EFECTIVO');
          setIsDelivery(draft.is_delivery ?? Boolean(draft.delivery_fee));
          setDeliveryAddress(draft.delivery_address ?? '');
          setDeliveryFeeInput(draft.delivery_fee ? String(draft.delivery_fee) : '');
          setAmountReceived(normalizeCashInput(draft.amount_received));
        }
        if (pendingPayment) {
          setQuote({
            ...pendingPayment.quote,
            delivery_fee: pendingPayment.quote.delivery_fee ?? 0,
            is_delivery: pendingPayment.quote.is_delivery ?? Boolean(pendingPayment.quote.delivery_fee),
            delivery_address: pendingPayment.quote.delivery_address ?? '',
            uuid: pendingPayment.uuid,
            shift_order_number: pendingPayment.shift_order_number,
            created_at: pendingPayment.created_at,
            consumption_type: pendingPayment.consumption_type,
            customer_name: pendingPayment.customer_name ?? '',
            price_confirmation_accepted: pendingPayment.price_confirmation_accepted,
          offline_created: pendingPayment.offline_created,
          });
          if (pendingPayment.payment_method) setPaymentMethod(pendingPayment.payment_method);
          setIsDelivery(pendingPayment.quote.is_delivery ?? Boolean(pendingPayment.quote.delivery_fee));
          setDeliveryAddress(pendingPayment.quote.delivery_address ?? '');
          setDeliveryFeeInput(pendingPayment.quote.delivery_fee ? String(pendingPayment.quote.delivery_fee) : '');
          setAmountReceived(normalizeCashInput(pendingPayment.amount_received));
          setPendingPaymentStatus('saved');
          if (pendingPayment.status === 'PAGO_RECIBIDO' || pendingPayment.status === 'CONSUMO_CONFIRMADO') {
            setPaymentReceivedPending(true);
            if (pendingPayment.conflict_error) {
              setPaymentConflictError(pendingPayment.conflict_error);
              setError(`Conflicto previo al registrar la venta #${pendingPayment.shift_order_number}: ${pendingPayment.conflict_error}`);
            } else if (pendingPayment.status === 'CONSUMO_CONFIRMADO') {
              setMessage(`Se encontró el borrador #${pendingPayment.shift_order_number} de un tipo retirado; descártalo para continuar.`);
            } else {
              setMessage(`Pago recibido en el equipo para la venta #${pendingPayment.shift_order_number}. No vuelvas a cobrar; reintenta el registro.`);
            }
          } else {
            setPreparedQuoteExpired(Date.now() >= new Date(pendingPayment.quote.valid_until).getTime());
            setMessage(`Se restauró la cotización #${pendingPayment.shift_order_number}. Revisa el estado del pago antes de continuar.`);
          }
        }
        setDraftLoaded(true);
      })
      .catch(() => {
        if (active) {
          setDraftLoadError(true);
          setDraftSaveStatus('error');
        }
      });
    return () => { active = false; };
  }, [shiftUuid, draftLoadAttempt]);

  useEffect(() => {
    if (!draftLoaded) return;
    let active = true;
    const writeVersion = ++draftWriteVersion.current;
    setDraftSaveStatus('saving');
    void guardarBorradorVentaPos(currentDraft())
      .then(() => { if (active && writeVersion === draftWriteVersion.current) setDraftSaveStatus('saved'); })
      .catch(() => { if (active && writeVersion === draftWriteVersion.current) setDraftSaveStatus('error'); });
    return () => { active = false; };

  }, [draftLoaded, shiftUuid, lines, customerName, consumptionType, paymentMethod, amountReceived, deliveryFeeInput, isDelivery, deliveryAddress]);

  const persistCurrentDraft = async (): Promise<boolean> => {
    const writeVersion = ++draftWriteVersion.current;
    setDraftSaveStatus('saving');
    try {
      await guardarBorradorVentaPos(currentDraft());
      if (writeVersion === draftWriteVersion.current) setDraftSaveStatus('saved');
      return true;
    } catch {
      if (writeVersion === draftWriteVersion.current) setDraftSaveStatus('error');
      return false;
    }
  };

  const clearSaleDraftAfterCompletion = async () => {
    setLines([]);
    setQuote(null);
    setAmountReceived('');
    setCustomerName('');
    setIsDelivery(false);
    setDeliveryAddress('');
    setDeliveryFeeInput('');
    // Persist the reset immediately so the next order cannot restore the prior
    // delivery fee from IndexedDB if the POS is reloaded between sales.
    try {
      await guardarBorradorVentaPos({
        ...currentDraft(),
        lines: [],
        customer_name: '',
        is_delivery: false,
        delivery_address: '',
        delivery_fee: 0,
        amount_received: '',
      });
    } catch {
      // The sale is already registered; the autosave effect retries this reset.
      setDraftSaveStatus('error');
    }
  };

  const persistPendingPayment = async (
    targetQuote: Quote,
    method: PaymentMethod | null,
    receivedAmount: string,
    status: PosPendingPaymentDraft['status'],
    paymentReceivedAt: string | null = null,
    conflictError: string | null = null,
  ): Promise<boolean> => {
    const writeVersion = ++paymentWriteVersion.current;
    setPendingPaymentStatus('saving');
    const { uuid, shift_order_number, created_at, customer_name, consumption_type, price_confirmation_accepted, ...quoteSnapshot } = targetQuote;
    try {
      await guardarCobroPendientePos({
        status,
        offline_created: targetQuote.offline_created,
        shift_uuid: shiftUuid,
        uuid,
        shift_order_number,
        created_at,
        customer_name,
        consumption_type,
        quote: quoteSnapshot,
        price_confirmation_accepted,
        payment_method: method,
        amount_received: receivedAmount,
        payment_received_at: paymentReceivedAt,
        conflict_error: conflictError,
      });
      if (writeVersion === paymentWriteVersion.current) setPendingPaymentStatus('saved');
      return true;
    } catch {
      if (writeVersion === paymentWriteVersion.current) setPendingPaymentStatus('error');
      return false;
    }
  };

  const createPrintJob = (targetQuote: Quote, method: PaymentMethod | null, receivedAmount: string, totalAmount = targetQuote.total_amount, paidAmount: number | null = null, changeGiven: number | null = null): Omit<PosPrintJob, 'saved_at'> => {
    const effectivePaid = method === 'EFECTIVO' ? paidAmount ?? parseCashInput(receivedAmount) : null;
    return {
      uuid: targetQuote.uuid, shift_uuid: shiftUuid, shift_order_number: targetQuote.shift_order_number,
      created_at: targetQuote.created_at, consumption_type: targetQuote.consumption_type, payment_method: method,
      customer_name: targetQuote.customer_name,
      is_delivery: targetQuote.is_delivery,
      delivery_address: targetQuote.delivery_address,
      delivery_fee: targetQuote.delivery_fee,
      total_amount: totalAmount, amount_paid: effectivePaid,
      change_given: method === 'EFECTIVO' ? changeGiven ?? Math.max(0, (effectivePaid ?? 0) - totalAmount) : null,
      items: targetQuote.items.map((item, index) => ({
        product_id: item.product_id, product_name: item.product_name, quantity: item.quantity,
        unit_price: item.unit_price, notes: item.notes ?? lines[index]?.notes ?? '', protein_choice: item.protein_choice ?? '', modifiers: item.modifiers,
      })),
      printed_at: null, print_error: null,
    };
  };

  const printStoredJob = async (job: PosPrintJob, reprint = false) => {
    setPrintingJobUuid(job.uuid);
    setPrintNotice(`Enviando comprobante y comanda para la venta #${job.shift_order_number}…`);
    try {
      await printPosSale(job, { reprint, openDrawer: !reprint && job.payment_method === 'EFECTIVO' });
      const printedAt = new Date().toISOString();
      await actualizarEstadoImpresionPos(job.uuid, printedAt, null).catch(() => undefined);
      setPrintJobs(await listarTrabajosImpresionPos());
      setPrintNotice(`Impresión solicitada para la venta #${job.shift_order_number}: comprueba que salieron ambos papeles${!reprint && job.payment_method === 'EFECTIVO' ? ' y que abrió la gaveta' : ''}.`);
    } catch (printError) {
      const reason = printError instanceof Error ? printError.message : 'No se pudo enviar el trabajo a la impresora.';
      await actualizarEstadoImpresionPos(job.uuid, null, reason).catch(() => undefined);
      setPrintJobs(await listarTrabajosImpresionPos().catch(() => printJobs));
      setPrintNotice(`La venta #${job.shift_order_number} quedó guardada, pero no se confirmó la impresión: ${reason}`);
    } finally { setPrintingJobUuid(null); }
  };

  const saveAndPrintSale = async (targetQuote: Quote, method: PaymentMethod | null, receivedAmount: string, sale?: Sale) => {
    const job = createPrintJob(targetQuote, method, receivedAmount, sale?.total_amount ?? targetQuote.total_amount, sale?.amount_paid ?? null, sale?.change_given ?? null);
    try { await guardarTrabajoImpresionPos(job); }
    catch { setPrintNotice(`La venta #${job.shift_order_number} se guardó, pero no se pudo respaldar el comprobante local para reimpresión.`); }
    await printStoredJob({ ...job, saved_at: new Date().toISOString() });
  };

  const queueOfflineSale = async (targetQuote: Quote): Promise<boolean> => {
    try {
      const orderPaymentMethod = paymentMethod;
      const received = parseCashInput(amountReceived);
      if (orderPaymentMethod === 'EFECTIVO' && (received === null || received < targetQuote.total_amount)) {
        setError('El efectivo recibido debe cubrir el total de la venta.');
        return false;
      }
      await guardarVentaOfflineEnColaPos({
        uuid: targetQuote.uuid,
        shift_order_number: targetQuote.shift_order_number,
        shift_uuid: shiftUuid,
        created_at: targetQuote.created_at,
        offline_created: true,
        customer_name: targetQuote.customer_name,
        consumption_type: targetQuote.consumption_type,
        payment_method: orderPaymentMethod,
        is_delivery: targetQuote.is_delivery,
        delivery_address: targetQuote.delivery_address,
        delivery_fee: targetQuote.delivery_fee,
        ...(orderPaymentMethod === 'EFECTIVO' && received !== null ? { amount_received: received } : {}),
        items: targetQuote.items.map((item, index) => ({
          product_id: item.product_id,
          product_name: item.product_name,
          quantity: item.quantity,
          unit_price: item.unit_price,
          notes: item.notes ?? lines[index]?.notes ?? '',
          protein_choice: item.protein_choice ?? lines[index]?.protein_choice ?? '',
          modifiers: item.modifiers,
        })),
      });
      await eliminarCobroPendientePos(shiftUuid);
      await saveAndPrintSale(targetQuote, orderPaymentMethod, amountReceived);
      void playSaleSuccessSound();
      setPendingPaymentStatus('idle');
      setPaymentReceivedPending(false);
      setPaymentConflictError(null);
      setPaymentRecordWriteFailed(false);
      setOfflineOrders(await listarVentasOfflineEnColaPos(shiftUuid));
      const offlineChange = orderPaymentMethod === 'EFECTIVO' && received !== null ? Math.max(0, received - targetQuote.total_amount) : null;
      setMessage(`Venta #${targetQuote.shift_order_number} guardada. Total ${formatPrice(targetQuote.total_amount)}${offlineChange !== null ? ` · Vuelto ${formatPrice(offlineChange)}` : ''}.`);
      await clearSaleDraftAfterCompletion();
      await onSale(targetQuote.shift_order_number + 1);
      if (!offlineMode && navigator.onLine) void syncOfflineOrders();
      return true;
    } catch (error) {
      setPaymentReceivedPending(true);
      setError(error instanceof Error ? error.message : 'No se pudo guardar la venta en la cola offline. No vuelvas a cobrar.');
      return false;
    }
  };

  const loadCatalog = async (background = false) => {
    if (catalogSyncInProgress.current) return;
    catalogSyncInProgress.current = true;
    if (!background) { setLoadingCatalog(true); setError(''); }
    let savedCatalog: StoredCatalog | null = null;
    try {
      savedCatalog = await cargarCatalogoPos();
      if (savedCatalog) setCatalog({ ...savedCatalog.catalog, modifiers: deduplicarModificadores(savedCatalog.catalog.modifiers) });
    } catch {
      // Almacenamiento local no accesible
    }

    try {
      if (offlineMode) {
        if (!savedCatalog) setError('No hay un catálogo guardado disponible sin conexión.');
        return;
      }

      try {
        const cursor = savedCatalog?.catalog.generated_at;
        const needsProductDetails = Boolean(savedCatalog?.catalog.products.some(product =>
          savedCatalog.catalog.categories.some(category => category.id === product.category_id && category.slug === 'sandwiches')
          && (product.description === undefined || product.ingredients === undefined)
        ));
        const isRealServerCatalog = Boolean(
          savedCatalog?.server_synced &&
          !needsProductDetails &&
          cursor &&
          cursor !== 'offline-fallback' &&
          cursor !== '2026-01-01T00:00:00.000Z' &&
          !cursor.startsWith('2026-01-01') &&
          !Number.isNaN(Date.parse(cursor))
        );
        const endpoint = isRealServerCatalog
          ? `/api/pos/catalog/?updated_after=${encodeURIComponent(cursor!)}`
          : '/api/pos/catalog/';
        const response = await solicitarApi<CatalogDelta>(endpoint);
        const freshCatalog = isRealServerCatalog && savedCatalog
          ? applyCatalogDelta(savedCatalog.catalog, response)
          : response;

        if (!offlineMode) {
          try {
            const needsSync = !freshCatalog.modifiers || freshCatalog.modifiers.length === 0 || freshCatalog.modifiers.some(m => m.updated_at === '2026-01-01T00:00:00.000Z');
            if (needsSync) {
              const synced = await asegurarModificadoresEnServidor(freshCatalog.modifiers);
              if (synced && synced.length > 0) {
                freshCatalog.modifiers = synced;
              }
            }
          } catch (err) {
            console.warn('No se pudo verificar o asegurar modificadores en servidor:', err);
          }
        }

        freshCatalog.modifiers = deduplicarModificadores(freshCatalog.modifiers);
        if (!freshCatalog.modifiers || freshCatalog.modifiers.length === 0) {
          freshCatalog.modifiers = obtenerCatalogoBasePos().modifiers;
        }
        setCatalog(freshCatalog);

        // Reconcile and re-map any existing cart lines or selected items
        // to guarantee they use real PostgreSQL primary keys
        setLines(prevLines => {
          if (!prevLines.length) return prevLines;
          return prevLines.map(line => {
            const match = freshCatalog.products.find(p =>
              p.id === line.product_id ||
              p.name.trim().toLowerCase() === line.product_name.trim().toLowerCase()
            );
            if (!match) return line;
            const remappedModifiers = line.modifiers.map(mod => {
              const modMatch = freshCatalog.modifiers.find(m =>
                m.id === mod.modifier_id ||
                m.name.trim().toLowerCase() === mod.modifier_name.trim().toLowerCase()
              );
              return modMatch
                ? { ...mod, modifier_id: modMatch.id, modifier_name: modMatch.name, price_at_sale: modMatch.price }
                : mod;
            });
            return {
              ...line,
              product_id: match.id,
              product_name: match.name,
              unit_price: match.price,
              modifiers: remappedModifiers,
            };
          });
        });

        try {
          await guardarCatalogoPos(freshCatalog, true);
        } catch {
          // No se pudo guardar el catálogo localmente
        }
      } catch (e) {
        if (!savedCatalog) {
          setError(e instanceof Error ? e.message : 'No se pudo cargar el catálogo y no hay una copia local disponible.');
        }
      }
    } finally {
      catalogSyncInProgress.current = false;
      if (!background) setLoadingCatalog(false);
    }
  };
  const loadOrders = async () => {
    try { const result = await solicitarApi<OrderHistory>('/api/orders/'); setOrders(result.orders); }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo consultar el historial del turno.'); }
  };
  const loadOfflineOrders = async () => {
    const queue = await listarVentasOfflineEnColaPos(shiftUuid);
    setOfflineOrders(queue);
    return queue;
  };
  const loadOfflineCancellations = async () => {
    const queue = await listarAnulacionesOfflinePos(shiftUuid);
    setOfflineCancellations(queue);
    return queue;
  };
  const syncOfflineOrders = async () => {
    if (offlineMode || !navigator.onLine || syncInProgress.current) return;
    syncInProgress.current = true;
    setSyncingOfflineOrders(true);
    try {
      const queue = await loadOfflineOrders();
      const cancellationQueue = await loadOfflineCancellations();
      let syncFailed = false;
      for (const order of queue) {
        try {
          const { saved_at: _savedAt, sync_error: _syncError, ...payload } = order;
          await solicitarApi('/api/orders/sync/', { method: 'POST', body: payload });
          await eliminarVentaOfflineDeColaPos(order.uuid);
        } catch (error) {
          await marcarErrorVentaOfflineEnColaPos(order.uuid, error instanceof Error ? error.message : 'No se pudo sincronizar.');
          syncFailed = true;
          break;
        }
      }
      if (!syncFailed) {
        for (const cancellation of cancellationQueue) {
          try {
            await solicitarApi(`/api/orders/${cancellation.order_uuid}/cancel/`, { method: 'POST', body: { reason: cancellation.reason } });
            await eliminarAnulacionOfflinePos(cancellation.order_uuid);
          } catch (error) {
            await marcarErrorAnulacionOfflinePos(cancellation.order_uuid, error instanceof Error ? error.message : 'No se pudo sincronizar la anulación.');
            syncFailed = true;
            break;
          }
        }
      }
      const remaining = await loadOfflineOrders();
      const remainingCancellations = await loadOfflineCancellations();
      if (navigator.onLine && !syncFailed) {
        await loadOrders();
        if ((queue.length > 0 || cancellationQueue.length > 0) && remaining.length === 0 && remainingCancellations.length === 0) await onSale();
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : 'No se pudo procesar la cola local.');
    } finally { syncInProgress.current = false; setSyncingOfflineOrders(false); }
  };
  useEffect(() => {
    void loadCatalog();
    void Promise.all([loadOfflineOrders(), loadOfflineCancellations()]).then(([queue, cancellations]) => { if (!offlineMode && navigator.onLine && (queue.length || cancellations.length)) void syncOfflineOrders(); }).catch(() => setError('No se pudo consultar la cola de ventas guardadas.'));
    if (!offlineMode) void loadOrders();
    const handleOnline = () => { if (!offlineMode) { void loadCatalog(true); void syncOfflineOrders(); } };
    const handleCatalogUpdated = () => { if (!offlineMode) void loadCatalog(true); };
    const catalogRefreshTimer = window.setInterval(() => {
      if (!offlineMode && navigator.onLine) void loadCatalog(true);
    }, 60_000);
    window.addEventListener('online', handleOnline);
    window.addEventListener('pos:catalog-updated', handleCatalogUpdated);
    return () => {
      window.clearInterval(catalogRefreshTimer);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('pos:catalog-updated', handleCatalogUpdated);
    };
  }, [shiftUuid, offlineMode]);

  const products = useMemo(() => {
    const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es-CL').trim();
    const query = normalize(productSearch);
    return catalog?.products.filter(product =>
      (category === 'all' || product.category_id === category)
      && (!query || normalize(product.name).includes(query))
    ) ?? [];
  }, [catalog, category, productSearch]);
  const invalidateQuote = () => {
    if (paymentReceivedPending) return;
    paymentWriteVersion.current += 1;
    setQuote(null);
    setPaymentConflictError(null);
    setPendingPaymentStatus('idle');
    void eliminarCobroPendientePos(shiftUuid).catch(() => setPendingPaymentStatus('error'));
  };
  const addProduct = async (product: Product) => {
    setLines(prev => [...prev, { key: crypto.randomUUID(), product_id: product.id, product_name: product.name, unit_price: product.price, quantity: 1, notes: '', modifiers: [] }]); invalidateQuote(); setMessage('');
  };
  const updateLine = (key: string, update: (line: CartLine) => CartLine) => { setLines(prev => prev.map(line => line.key === key ? update(line) : line)); invalidateQuote(); };
  const removeLine = (key: string) => { setLines(prev => prev.filter(line => line.key !== key)); invalidateQuote(); };

  const requestQuote = async () => {
    if (!lines.length || quote || paymentReceivedPending) return;
    const normalizedCustomerName = customerName.trim();
    if (!normalizedCustomerName) {
      setError('Ingresa el nombre del cliente antes de cotizar.');
      return;
    }
    if (isDelivery && !deliveryAddress.trim()) {
      setError('Ingresa la dirección para el pedido delivery.');
      return;
    }

    if (!await onBeforeCreateSale()) return;
    if (!catalog) {
      setError('El catálogo no está disponible.');
      return;
    }
    for (const line of lines) {
      const prodFound = catalog.products.find(product => product.id === line.product_id || product.name.trim().toLowerCase() === line.product_name.trim().toLowerCase());
      if (!prodFound || prodFound.is_active === false) {
        setError(`El producto "${line.product_name}" ya no está disponible en el catálogo. Quítalo del pedido antes de cotizar.`);
        return;
      }
      if (acceptsProteinChoice(prodFound, catalog) && !line.protein_choice) {
        setError(`Selecciona la proteína para ${line.product_name}.`);
        return;
      }
      for (const entry of line.modifiers) {
        const modFound = catalog.modifiers.find(modifier => modifier.id === entry.modifier_id || modifier.name.trim().toLowerCase() === entry.modifier_name.trim().toLowerCase());
        if (!modFound) {
          setError(`El modificador "${entry.modifier_name}" ya no existe en el catálogo. Quítalo de la lista antes de cotizar.`);
          return;
        }
        if (modFound.is_available === false || modFound.is_active === false) {
          setError(`El modificador "${entry.modifier_name}" no está disponible actualmente. Quítalo de la lista antes de cotizar.`);
          return;
        }
      }
    }
    setBusy(true); setError(''); setMessage('');
    try {
      if (!await persistCurrentDraft()) {
        setError('No se pudo guardar el borrador en este equipo. No se puede continuar con el cobro.');
        return;
      }
      const uuid = crypto.randomUUID();
      const createdAt = new Date().toISOString();
      let response: QuoteResponse;
      if (offlineMode) {
        const items = lines.map(line => {
          const product = catalog.products.find(item => item.id === line.product_id)
            || catalog.products.find(item => item.name.trim().toLowerCase() === line.product_name.trim().toLowerCase())!;
          const modifiers = line.modifiers.map(entry => {
            const modifier = catalog.modifiers.find(item => item.id === entry.modifier_id)
              || catalog.modifiers.find(item => item.name.trim().toLowerCase() === entry.modifier_name.trim().toLowerCase())!;
            return { modifier_id: modifier.id, modifier_name: modifier.name, price_at_sale: modifier.price, quantity_per_unit: entry.quantity_per_unit };
          });
          const extrasPerUnit = modifiers.reduce((sum, modifier) => sum + modifier.price_at_sale * modifier.quantity_per_unit, 0);
          return { product_id: product.id, product_name: product.name, quantity: line.quantity, unit_price: product.price, protein_choice: line.protein_choice ?? '', modifiers, line_total: line.quantity * (product.price + extrasPerUnit) };
        });
        const subtotal = items.reduce((sum, item) => sum + item.line_total, 0);
        const deliveryFee = consumptionType === 'PARA_LLEVAR' && isDelivery ? parseCashInput(deliveryFeeInput) ?? 0 : 0;
        response = { quote_token: '', valid_until: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), requires_confirmation: false, items, subtotal, is_delivery: consumptionType === 'PARA_LLEVAR' && isDelivery, delivery_address: consumptionType === 'PARA_LLEVAR' && isDelivery ? deliveryAddress.trim() : '', delivery_fee: deliveryFee, total_amount: subtotal + deliveryFee };
      } else {
        response = await solicitarApi<QuoteResponse>('/api/orders/quote/', { method: 'POST', body: {
        uuid,
        shift_order_number: Math.max(1, Number(nextOrderNumberRef.current) || Number(nextOrderNumber) || 1),
        created_at: createdAt,
        consumption_type: consumptionType,
        is_delivery: consumptionType === 'PARA_LLEVAR' && isDelivery,
        delivery_address: consumptionType === 'PARA_LLEVAR' && isDelivery ? deliveryAddress.trim() : '',
        delivery_fee: consumptionType === 'PARA_LLEVAR' && isDelivery ? parseCashInput(deliveryFeeInput) ?? 0 : 0,
        customer_name: normalizedCustomerName,
        items: lines.map(line => {
          const product = catalog!.products.find(p => p.id === line.product_id)
            || catalog!.products.find(p => p.name.trim().toLowerCase() === line.product_name.trim().toLowerCase())!;
          return {
            product_id: Number(product.id),
            expected_name: product.name,
            expected_unit_price: product.price,
            expected_updated_at: product.updated_at,
            quantity: Math.max(1, Number(line.quantity) || 1),
            notes: line.notes || '',
            protein_choice: line.protein_choice ?? '',
            modifiers: line.modifiers.map(entry => {
              const modifier = catalog!.modifiers.find(m => m.id === entry.modifier_id)
                || catalog!.modifiers.find(m => m.name.trim().toLowerCase() === entry.modifier_name.trim().toLowerCase());
              return {
                modifier_id: Number(modifier ? modifier.id : entry.modifier_id),
                expected_name: modifier ? modifier.name : entry.modifier_name,
                expected_price: modifier ? modifier.price : entry.price_at_sale,
                expected_updated_at: modifier?.updated_at,
                quantity_per_unit: Math.max(1, Number(entry.quantity_per_unit) || 1),
              };
            }),
          };
        }),
        } });
      }
      if (response.requires_confirmation && !await confirm({ title: 'Precio actualizado', message: `El catálogo cambió. Revisa el nuevo total de ${formatPrice(response.total_amount)} y confirma antes de continuar.`, confirmLabel: 'Aceptar precio', tone: 'warning' })) {
        setMessage('Cotización cancelada; no se habilitó el paso de pago.');
        return;
      }
      const quotedOrder: Quote = {
        ...response,
        items: response.items.map((item, index) => ({ ...item, notes: lines[index]?.notes ?? '', protein_choice: lines[index]?.protein_choice ?? item.protein_choice ?? '' })),
        uuid,
        shift_order_number: Math.max(1, Number(nextOrderNumberRef.current) || Number(nextOrderNumber) || 1),
        created_at: createdAt,
        customer_name: normalizedCustomerName,
        consumption_type: consumptionType,
        is_delivery: consumptionType === 'PARA_LLEVAR' && isDelivery,
        delivery_address: consumptionType === 'PARA_LLEVAR' && isDelivery ? deliveryAddress.trim() : '',
        price_confirmation_accepted: true,
        offline_created: offlineMode,
      };
      if (!await persistPendingPayment(quotedOrder, paymentMethod, amountReceived, 'PREPARADO')) {
        setError('No se pudo guardar localmente la cotización, el UUID y el folio. El paso de pago no se habilitó.');
        return;
      }
      setQuote(quotedOrder);
    } catch (e) {
      console.error('Error al cotizar carrito:', e);
      setError(e instanceof Error ? e.message : 'No se pudo cotizar el carrito.');
    }
    finally { setBusy(false); }
  };

  const registerSavedPayment = async () => {
    if (!quote) return;
    if (quote.consumption_type === 'CONSUMO') {
      await discardLegacyQuote();
      return;
    }
    if (offlineMode || quote.offline_created) {
      await queueOfflineSale(quote);
      return;
    }
    setBusy(true); setError(''); setMessage('');
    try {
      const sale = await solicitarApi<Sale>('/api/orders/', { method: 'POST', body: {
        uuid: quote.uuid,
        shift_order_number: quote.shift_order_number,
        quote_token: quote.quote_token,
        payment_method: paymentMethod,
        ...(paymentMethod === 'EFECTIVO' ? { amount_received: parseCashInput(amountReceived) } : {}),
        confirm_repriced: quote.requires_confirmation && quote.price_confirmation_accepted,
      } });
      void playSaleSuccessSound();
      const orderPaymentMethod = paymentMethod;
      const printJob = createPrintJob(quote, orderPaymentMethod, amountReceived, sale.total_amount, sale.amount_paid, sale.change_given);
      try { await guardarTrabajoImpresionPos(printJob); }
      catch { setPrintNotice(`La venta #${sale.shift_order_number} quedó guardada, pero no se pudo respaldar el comprobante local para reimpresión.`); }
      await eliminarCobroPendientePos(shiftUuid);
      setPendingPaymentStatus('idle');
      setPaymentReceivedPending(false);
      setPaymentConflictError(null);
      setPaymentRecordWriteFailed(false);
      setMessage(`Venta #${sale.shift_order_number} guardada. Total ${formatPrice(sale.total_amount)}${sale.change_given !== null ? ` · Vuelto ${formatPrice(sale.change_given)}` : ''}.`);
      await clearSaleDraftAfterCompletion();
      await printStoredJob({ ...printJob, saved_at: new Date().toISOString() });
      await loadOrders();
      try { await onSale(); }
      catch { setError('La venta quedó guardada. No se pudo actualizar el folio; recarga esta pantalla antes de iniciar otra venta.'); }
    } catch (e) {
      const isApiError = e instanceof ApiError || (e instanceof Error && typeof (e as { status?: unknown }).status === 'number');
      const status = isApiError ? (e as ApiError).status : undefined;
      const isConflictOrClientError = status !== undefined && status >= 400 && status < 500;

      if (isConflictOrClientError) {
        const errorMsg = e instanceof Error ? e.message : 'Conflicto al registrar la venta.';
        setPaymentReceivedPending(true);
        setPaymentConflictError(errorMsg);
        setError(`El servidor rechazó el registro (${status}): ${errorMsg}`);
        void persistPendingPayment(quote, paymentMethod, amountReceived, 'PAGO_RECIBIDO', null, errorMsg);
        void onSale().catch(() => undefined);
      } else {
        setPaymentReceivedPending(true);
        setPaymentConflictError(null);
        setError('El pago ya está respaldado en este equipo, pero el servidor aún no confirmó la venta. No cobres nuevamente; reintenta el registro cuando haya conexión.');
      }
    } finally { setBusy(false); }
  };

  const resolvePaymentConflict = async () => {
    const confirmed = await confirm({
      title: '¿Actualizar folio y desbloquear carrito?',
      message: 'Confirma únicamente si la venta ya figura en el historial del turno o si no se realizó un cobro doble al cliente. Se eliminará el cobro pendiente local y se actualizará el folio desde el servidor.',
      confirmLabel: 'Actualizar folio y desbloquear',
      tone: 'danger',
    });
    if (!confirmed) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      paymentWriteVersion.current += 1;
      await eliminarCobroPendientePos(shiftUuid);
      setQuote(null);
      setPendingPaymentStatus('idle');
      setPaymentReceivedPending(false);
      setPaymentRecordWriteFailed(false);
      setPreparedQuoteExpired(false);
      setPaymentConflictError(null);
      await loadOrders();
      try {
        await onSale();
      } catch {
        setError('El carrito fue desbloqueado, pero no se pudo sincronizar el folio del turno desde el servidor.');
      }
      setMessage('Carrito desbloqueado. Se sincronizó el folio del turno desde el servidor.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo eliminar el cobro pendiente local.');
    } finally {
      setBusy(false);
    }
  };

  const saveReceivedPaymentAndRegister = async () => {
    if (!quote) return;
    const received = parseCashInput(amountReceived);
    if (paymentMethod === 'EFECTIVO' && (received === null || received < quote.total_amount)) {
      setError('Ingresa el efectivo recibido antes de registrar el pago pendiente.');
      return;
    }
    const receivedAt = new Date().toISOString();
    if (!await persistPendingPayment(quote, paymentMethod, amountReceived, 'PAGO_RECIBIDO', receivedAt)) {
      setPaymentRecordWriteFailed(true);
      setError('No se pudo guardar el pago recibido. Mantén este turno abierto y no cobres nuevamente.');
      return;
    }
    setPaymentRecordWriteFailed(false);
    setPreparedQuoteExpired(false);
    setPaymentConflictError(null);
    setPaymentReceivedPending(true);
    setMessage('Pago respaldado localmente. La cotización venció; la venta queda pendiente de conciliación.');
    await registerSavedPayment();
  };

  const discardExpiredQuote = async () => {
    if (!quote || !await confirm({ title: 'Descartar cotización', message: 'Confirma que el cliente no pagó. Se descartará esta cotización vencida y podrás preparar una nueva.', confirmLabel: 'Descartar cotización', tone: 'warning' })) return;
    try {
      await eliminarCobroPendientePos(shiftUuid);
      setQuote(null);
      setPreparedQuoteExpired(false);
      setPaymentConflictError(null);
      setPendingPaymentStatus('idle');
      setMessage('Cotización vencida descartada; puedes volver a cotizar.');
    } catch {
      setPendingPaymentStatus('error');
      setError('No se pudo limpiar la cotización vencida. Se mantiene bloqueada para proteger el folio.');
    }
  };

  const discardLegacyQuote = async () => {
    if (!quote || quote.consumption_type !== 'CONSUMO') return;
    if (!await confirm({ title: 'Descartar cotización antigua', message: 'Este pedido fue creado con el tipo que se retiró y no tiene un pago asociado. Se quitará el borrador local; las ventas ya registradas no se modificarán.', confirmLabel: 'Descartar borrador', tone: 'warning' })) return;
    try {
      await eliminarCobroPendientePos(shiftUuid);
      setQuote(null);
      setPaymentReceivedPending(false);
      setPreparedQuoteExpired(false);
      setPendingPaymentStatus('idle');
      setMessage('Borrador antiguo descartado. Puedes volver a cotizar el pedido con un medio de pago.');
    } catch {
      setError('No se pudo retirar el borrador antiguo; se mantiene bloqueado para proteger el folio.');
    }
  };

  const saveSale = async () => {
    if (!quote) return;
    if (quote.consumption_type === 'CONSUMO') {
      setError('Esta cotización pertenece al tipo de pedido retirado. Descártala y vuelve a cotizar con un medio de pago.');
      return;
    }
    if (paymentReceivedPending) {
      await registerSavedPayment();
      return;
    }
    const received = parseCashInput(amountReceived);
    if (paymentMethod === 'EFECTIVO' && (received === null || received < quote.total_amount)) { setError('El efectivo recibido debe ser un monto entero que cubra el total.'); return; }
    if (!quote.offline_created && Date.now() >= new Date(quote.valid_until).getTime()) {
      setPreparedQuoteExpired(true);
      setError('La cotización venció. Confirma si el pago ya se recibió antes de descartarla o registrarla para conciliación.');
      return;
    }
    if (!await persistCurrentDraft()) {
      setError('No se pudo guardar el borrador en este equipo. No se puede continuar con el cobro.');
      return;
    }
    const receivedAt = new Date().toISOString();
    if (!await persistPendingPayment(quote, paymentMethod, amountReceived, 'PAGO_RECIBIDO', receivedAt)) {
      setPaymentRecordWriteFailed(true);
      setError('No se pudo respaldar localmente la recepción del pago. Mantén esta venta abierta y no vuelvas a cobrarla.');
      return;
    }
    setPaymentRecordWriteFailed(false);
    setPaymentReceivedPending(true);
    await registerSavedPayment();
  };

  const updatePaymentMethod = (method: PaymentMethod) => {
    setPaymentMethod(method);
    if (quote && !paymentReceivedPending) void persistPendingPayment(quote, method, amountReceived, 'PREPARADO');
  };

  const updateAmountReceived = (value: string) => {
    setAmountReceived(value);
    if (quote && !paymentReceivedPending) void persistPendingPayment(quote, paymentMethod, value, 'PREPARADO');
  };

  const cancelOrder = async (order: OrderHistoryItem) => {
    const reason = await prompt({ title: `Anular venta #${order.shift_order_number}`, message: 'Indica el motivo para conservarlo junto al registro de la venta.', inputLabel: 'Motivo de anulación', placeholder: 'Ej.: pedido duplicado', confirmLabel: 'Continuar', tone: 'danger' });
    if (reason === null) return;
    if (!await confirm({ title: 'Confirmar anulación', message: `Se anulará la venta #${order.shift_order_number} por ${formatPrice(order.total_amount)}. El motivo quedará guardado en el historial.`, confirmLabel: 'Anular venta', tone: 'danger' })) return;
    setBusy(true); setError(''); setMessage('');
    try {
      await solicitarApi(`/api/orders/${order.uuid}/cancel/`, { method: 'POST', body: { reason: reason.trim() } });
      setMessage(`Venta #${order.shift_order_number} anulada. El registro se conserva con su motivo.`);
      await loadOrders();
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo anular la venta.'); }
    finally { setBusy(false); }
  };

  const cancelOfflineOrder = async (order: PosOfflineOrder) => {
    const reason = await prompt({ title: `Anular venta #${order.shift_order_number}`, message: 'Indica el motivo para conservarlo junto al registro de la venta.', inputLabel: 'Motivo de anulación', placeholder: 'Ej.: pedido duplicado', confirmLabel: 'Continuar', tone: 'danger' });
    if (reason === null) return;
    if (!await confirm({ title: 'Confirmar anulación', message: `Se anulará la venta #${order.shift_order_number}. El motivo quedará guardado en el historial.`, confirmLabel: 'Anular venta', tone: 'danger' })) return;
    const total = order.items.reduce((sum, item) => sum + item.quantity * (item.unit_price + item.modifiers.reduce((extra, modifier) => extra + modifier.price_at_sale * modifier.quantity_per_unit, 0)), 0) + (order.delivery_fee ?? 0);
    try {
      await guardarAnulacionOfflinePos({ order_uuid: order.uuid, shift_uuid: order.shift_uuid, shift_order_number: order.shift_order_number, reason: reason.trim(), requested_at: new Date().toISOString() });
      setOfflineOrders(await listarVentasOfflineEnColaPos(shiftUuid));
      setOfflineCancellations(await listarAnulacionesOfflinePos(shiftUuid));
      setMessage(`Venta #${order.shift_order_number} anulada. El registro se conserva con su motivo.`);
      if (offlineMode) await onSale(undefined, { payment_method: order.payment_method, total_amount: total });
      if (!offlineMode && navigator.onLine) void syncOfflineOrders();
    } catch (error) { setError(error instanceof Error ? error.message : 'No se pudo anular la venta.'); }
  };

  const discardLegacyOfflineOrder = async (order: PosOfflineOrder) => {
    if (order.consumption_type !== 'CONSUMO') return;
    if (!await confirm({ title: `Retirar pedido antiguo #${order.shift_order_number}`, message: 'Este pedido local pertenece al tipo retirado y no tiene un pago asociado. Se quitará solo de la cola de este equipo; pedidos ya sincronizados no se modifican.', confirmLabel: 'Retirar borrador', tone: 'warning' })) return;
    try {
      await eliminarVentaOfflineDeColaPos(order.uuid);
      await eliminarAnulacionOfflinePos(order.uuid).catch(() => undefined);
      setOfflineOrders(await listarVentasOfflineEnColaPos(shiftUuid));
      setOfflineCancellations(await listarAnulacionesOfflinePos(shiftUuid));
      setMessage(`Borrador antiguo #${order.shift_order_number} retirado de la cola local.`);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'No se pudo retirar el borrador antiguo.');
    }
  };

  const modifiersFor = (line: CartLine) => line.modifiers.reduce((sum, value) => {
    const mod = catalog?.modifiers.find(m => m.id === value.modifier_id || m.name.trim().toLowerCase() === value.modifier_name.trim().toLowerCase());
    return sum + (mod ? mod.price : value.price_at_sale) * value.quantity_per_unit;
  }, 0);

  return <section className="pos-sales-container space-y-5 rounded-2xl border border-white/10 bg-[#171717] p-5 shadow-xl sm:p-6">
    <header className="flex flex-wrap items-center justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-wider text-[#FACC15]">Venta</p><h2 className="mt-1 font-heading text-2xl font-bold text-white">Folio #{String(nextOrderNumber).padStart(3, '0')}</h2></div><button className={button} type="button" onClick={() => void loadCatalog()} disabled={loadingCatalog || offlineMode}><RefreshCw className="mr-2 inline h-4 w-4"/>Actualizar menú</button></header>
    {!offlineMode && [...offlineOrders.map(order => order.sync_error), ...offlineCancellations.map(item => item.sync_error)].filter(Boolean).length > 0 && <div role="status" className="rounded-xl border border-amber-500/25 bg-amber-950/20 p-4 text-sm text-amber-100"><div className="flex flex-wrap items-center justify-between gap-2"><strong>{offlineOrders.length} ventas y {offlineCancellations.length} anulaciones pendientes</strong><button type="button" className="rounded-lg border border-amber-200/30 px-3 py-1.5 text-xs font-semibold text-amber-100 disabled:opacity-50" disabled={syncingOfflineOrders || !navigator.onLine} onClick={() => void syncOfflineOrders()}>Reintentar sincronización</button></div><p className="mt-2 text-xs text-amber-200">{offlineOrders.find(order => order.sync_error)?.sync_error ?? offlineCancellations.find(item => item.sync_error)?.sync_error}</p></div>}
    {draftLoadError && (
      <Alert
        severity="error"
        action={
          <button type="button" className="underline font-bold text-white hover:text-white/80" onClick={() => setDraftLoadAttempt(attempt => attempt + 1)}>
            Reintentar
          </button>
        }
      >
        No se pudo leer el borrador de venta en este equipo; el cobro está bloqueado.
      </Alert>
    )}
    {/* Floating Material-UI Popup Alert (Toast) */}
    <PosSnackbarAlert
      open={Boolean(message)}
      severity="success"
      message={message}
      onClose={() => setMessage('')}
    />
    <PosSnackbarAlert
      open={Boolean(error)}
      severity="error"
      message={error}
      onClose={() => setError('')}
    />
    {paymentReceivedPending && (
      <Alert
        severity={paymentConflictError ? 'error' : 'warning'}
        action={quote?.consumption_type === 'CONSUMO'
          ? <button type="button" className="rounded-lg bg-amber-300 px-4 py-2 font-bold text-black disabled:opacity-50" disabled={busy || pendingPaymentStatus !== 'saved'} onClick={() => void discardLegacyQuote()}>Descartar borrador antiguo</button>
          : <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="rounded-lg bg-amber-300 px-4 py-2 font-bold text-black disabled:opacity-50" disabled={busy || pendingPaymentStatus !== 'saved'} onClick={() => void registerSavedPayment()}>{busy ? 'Registrando…' : 'Reintentar registro'}</button>
              {paymentConflictError && <button type="button" className="rounded-lg bg-white px-4 py-2 font-bold text-red-700 hover:bg-gray-100 disabled:opacity-50" disabled={busy} onClick={() => void resolvePaymentConflict()}>Actualizar folio y desbloquear carrito</button>}
            </div>}
      >
        {quote?.consumption_type === 'CONSUMO'
          ? 'Este borrador usa un tipo de pedido retirado y no tiene un pago asociado.'
          : paymentConflictError
            ? <><strong>Conflicto con el servidor: </strong>{paymentConflictError}<p className="mt-1 text-xs opacity-90">Si la venta ya fue registrada por otra operación o no se realizó un cobro doble, puedes actualizar el folio y desbloquear el carrito.</p></>
            : 'El pago ya se guardó en este equipo. No lo cobres de nuevo; solo falta confirmar el registro en el servidor.'}
      </Alert>
    )}
    {paymentRecordWriteFailed && quote && (
      <Alert
        severity="error"
        action={
          <button type="button" disabled={busy || pendingPaymentStatus === 'saving'} className="rounded-lg bg-red-200 px-4 py-2 font-bold text-black disabled:opacity-50" onClick={() => void saveReceivedPaymentAndRegister()}>
            Reintentar respaldo local
          </button>
        }
      >
        La recepción del pago no quedó respaldada. No cobres otra vez; mantén esta venta abierta e intenta guardar el registro.
      </Alert>
    )}
    {preparedQuoteExpired && (
      <Alert
        severity="warning"
        action={
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy || pendingPaymentStatus !== 'saved'} className="rounded-lg bg-amber-300 px-4 py-2 font-bold text-black disabled:opacity-50" onClick={() => void saveReceivedPaymentAndRegister()}>
              El pago se recibió
            </button>
            <button type="button" disabled={busy} className="rounded-lg border border-white/20 px-4 py-2 font-semibold text-white disabled:opacity-50" onClick={() => void discardExpiredQuote()}>
              El cliente no pagó; descartar
            </button>
          </div>
        }
      >
        La cotización venció. Verifica si el cliente alcanzó a pagar antes de continuar.
      </Alert>
    )}
    {pendingPaymentStatus === 'error' && quote && (
      <Alert severity="error">
        No se pudo respaldar el cobro local. No recibas el pago y reintenta la cotización.
      </Alert>
    )}
    <fieldset disabled={busy || syncingOfflineOrders || !draftLoaded || paymentReceivedPending || preparedQuoteExpired || paymentRecordWriteFailed || shiftSyncBlocked || (!offlineMode && offlineOrders.length > 0)} className="pos-sales-fields grid min-w-0 gap-5 border-0 p-0 lg:grid-cols-[1.1fr_0.9fr]">
      <div className="min-w-0 space-y-3"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-gray-300"><Filter className="h-4 w-4 text-[#FACC15]" />Filtrar productos</h3><span className="text-xs text-gray-500">{products.length} {products.length === 1 ? 'producto' : 'productos'}</span></div>
        <label className="sr-only" htmlFor="pos-product-search">Buscar producto por nombre</label>
        <div className="relative">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" />
          <input
            ref={productSearchRef}
            id="pos-product-search"
            type="search"
            autoComplete="off"
            value={productSearch}
            onChange={event => setProductSearch(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.preventDefault();
                setProductSearch('');
              } else if (event.key === 'Enter' && products.length > 0) {
                event.preventDefault();
                void addProduct(products[0]);
              }
            }}
            placeholder="Buscar producto por nombre…"
            aria-label="Buscar producto por nombre"
            className="pos-product-search-field w-full rounded-xl py-3 pl-10 pr-11 text-sm focus:outline-none focus:ring-2 focus:ring-[#FACC15]/15"
          />
          {productSearch && <button type="button" onClick={() => { setProductSearch(''); productSearchRef.current?.focus(); }} aria-label="Limpiar búsqueda" className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-2 text-gray-400 hover:bg-white/10 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#FACC15]"><X aria-hidden="true" className="h-4 w-4" /></button>}
        </div>
        <nav aria-label="Filtrar productos por categoría" className="pos-category-filters flex flex-wrap gap-2">
        <button aria-pressed={category === 'all'} className={`pos-filter-chip ${category === 'all' ? 'is-active' : ''}`} type="button" onClick={() => setCategory('all')}>Todos</button>{catalog?.categories.map(c => <button aria-pressed={category === c.id} className={`pos-filter-chip ${category === c.id ? 'is-active' : ''}`} type="button" key={c.id} onClick={() => setCategory(c.id)}>{c.slug === 'ases' ? 'AS' : c.name}</button>)}
      </nav>
        {loadingCatalog ? <p className="text-sm text-gray-400">Cargando productos…</p> : products.length ? <div className="pos-product-grid grid grid-cols-2 gap-2">{products.map(p => { const imageUrl = p.image_url || BASE_PRODUCT_IMAGES.get(p.slug) || ''; return <button type="button" key={p.id} disabled={!draftLoaded} onClick={() => void addProduct(p)} className="pos-product-card min-h-20 rounded-xl p-3 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FACC15] disabled:opacity-50"><span className="pos-product-card-image">{imageUrl ? <img src={imageUrl} alt="" loading="lazy" onError={event => { event.currentTarget.parentElement?.classList.add('has-error'); event.currentTarget.remove(); }} /> : <ImageIcon aria-hidden="true" />}</span><span className="pos-product-card-details"><span className="pos-product-card-name">{p.name}</span><span className="pos-product-card-price">{formatPrice(p.price)}</span></span></button>; })}</div> : <div className="pos-product-empty rounded-xl border border-dashed px-4 py-8 text-center"><p className="pos-product-empty-title text-sm font-medium">No encontramos productos</p><p className="pos-product-empty-copy mt-1 text-xs">Prueba otro nombre o cambia la categoría.</p>{(productSearch || category !== 'all') && <button type="button" className="mt-3 text-sm font-semibold text-[#FACC15] underline underline-offset-4" onClick={() => { setProductSearch(''); setCategory('all'); productSearchRef.current?.focus(); }}>Limpiar filtros</button>}</div>}
      </div>
      <div className="pos-cart-column min-w-0 space-y-4">
        {!lines.length ? <div className="rounded-xl border border-dashed border-white/15 p-6 text-center text-sm text-gray-500"><ShoppingCart className="mx-auto mb-2 h-6 w-6"/>Agrega productos a la venta.</div> : <div className="space-y-3">{lines.map(line => {const currentProduct = catalog?.products.find(p => p.id === line.product_id); const product = currentProduct ?? {name: line.product_name, price: line.unit_price}; return <article key={line.key} className="rounded-xl border border-white/10 bg-[#0D0D0D] p-3"><div className="flex items-start justify-between gap-2"><div><p className="text-sm font-semibold text-white">{product.name}</p><p className="text-xs text-gray-400">{formatPrice(product.price + modifiersFor(line))} c/u</p>{catalog && !currentProduct && <p className="mt-1 text-xs text-amber-300">Ya no está en el catálogo. Quita esta línea para continuar.</p>}</div><button className="pos-remove-line" aria-label="Quitar producto" title="Quitar producto" type="button" onClick={() => removeLine(line.key)}><Trash2 aria-hidden="true" className="h-4 w-4"/></button></div>
          <div className="mt-2 flex items-center gap-2"><button className={button} type="button" aria-label="Disminuir cantidad" onClick={() => updateLine(line.key, l => ({...l, quantity: Math.max(1, l.quantity - 1)}))}><Minus className="h-4 w-4"/></button><span className="min-w-6 text-center">{line.quantity}</span><button className={button} type="button" aria-label="Aumentar cantidad" onClick={() => updateLine(line.key, l => ({...l, quantity: l.quantity + 1}))}><Plus className="h-4 w-4"/></button></div>
          {catalog && !!(catalog.modifiers.length || line.modifiers.length) && <details className="pos-modifier-disclosure mt-3">
            <summary aria-label={`Mostrar u ocultar agregados de ${product.name}`}>
              <span><strong>Agregados y exclusiones</strong><small>{line.modifiers.length ? `${line.modifiers.length} seleccionado${line.modifiers.length === 1 ? '' : 's'}` : 'Sin modificaciones'}</small></span>
              <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0" />
            </summary>
            <div className="pos-modifier-options">
              {deduplicarModificadores(catalog.modifiers)
                .filter(m => m.is_available !== false && m.is_active !== false)
                .map(m => {
                  const selected = line.modifiers.find(x => x.modifier_id === m.id || x.modifier_name.trim().toLowerCase() === m.name.trim().toLowerCase());
                  return (
                    <div className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs" key={m.id}>
                      <label className="flex min-h-8 flex-1 cursor-pointer items-center gap-2 text-gray-300">
                        <input
                          type="checkbox"
                          checked={!!selected}
                          onChange={e => updateLine(line.key, l => ({
                            ...l,
                            modifiers: e.target.checked
                              ? [...l.modifiers.filter(x => x.modifier_id !== m.id && x.modifier_name.trim().toLowerCase() !== m.name.trim().toLowerCase()), { modifier_id: m.id, modifier_name: m.name, price_at_sale: m.price, quantity_per_unit: 1 }]
                              : l.modifiers.filter(x => x.modifier_id !== m.id && x.modifier_name.trim().toLowerCase() !== m.name.trim().toLowerCase()),
                          }))}
                        />
                        {m.name} {m.price ? `(+${formatPrice(m.price)})` : '(sin costo)'}
                      </label>
                      {selected && m.modifier_type === 'EXTRA_PAGO' && (
                        <input
                          aria-label={`Cantidad de ${m.name}`}
                          className="w-14 rounded border border-white/10 bg-[#171717] px-2 py-1 text-white"
                          type="number"
                          min="1"
                          max="20"
                          value={selected.quantity_per_unit}
                          onChange={e => updateLine(line.key, l => ({
                            ...l,
                            modifiers: l.modifiers.map(x => (x.modifier_id === m.id || x.modifier_name.trim().toLowerCase() === m.name.trim().toLowerCase())
                              ? { ...x, quantity_per_unit: Math.max(1, Number(e.target.value)) }
                              : x
                            ),
                          }))}
                        />
                      )}
                    </div>
                  );
                })}
              {line.modifiers
                .filter(entry => !deduplicarModificadores(catalog.modifiers).some(modifier =>
                  (modifier.id === entry.modifier_id || modifier.name.trim().toLowerCase() === entry.modifier_name.trim().toLowerCase()) &&
                  modifier.is_available !== false &&
                  modifier.is_active !== false
                ))
                .map(entry => (
                  <div key={entry.modifier_id || entry.modifier_name} className="flex items-center justify-between rounded border border-amber-500/20 bg-amber-950/20 px-2 py-1 text-xs text-amber-200">
                    <span>{entry.modifier_name} no está disponible actualmente.</span>
                    <button
                      type="button"
                      className="underline"
                      onClick={() => updateLine(line.key, current => ({
                        ...current,
                        modifiers: current.modifiers.filter(modifier =>
                          modifier.modifier_id !== entry.modifier_id &&
                          modifier.modifier_name.trim().toLowerCase() !== entry.modifier_name.trim().toLowerCase()
                        ),
                      }))}
                    >
                      Quitar
                    </button>
                  </div>
                ))}
            </div>
          </details>}
          {acceptsProteinChoice(currentProduct, catalog) && <label className="mt-3 block text-xs font-semibold text-gray-300">Proteína <span className="text-red-300">*</span><select required className="mt-1 w-full rounded-lg border border-white/10 bg-[#171717] px-3 py-2 text-sm text-white" value={line.protein_choice ?? ''} onChange={event => updateLine(line.key, current => ({ ...current, protein_choice: event.target.value as ProteinChoice | '' }))}><option value="">Selecciona proteína</option><option value="CHURRASCO">Churrasco</option><option value="LOMO">Lomo</option><option value="MECHADA">Mechada</option><option value="POLLO">Pollo</option><option value="HAMBURGUESA">Hamburguesa</option></select></label>}
          <input className="mt-3 w-full rounded-lg border border-white/10 bg-[#171717] px-3 py-2 text-xs text-white" maxLength={150} placeholder="Nota para cocina (opcional)" value={line.notes} onChange={e => updateLine(line.key, l => ({...l, notes: e.target.value}))}/>
        </article>;})}</div>}
        <label className="block text-xs font-bold uppercase tracking-wider text-gray-300">Nombre del cliente <span className="text-red-300">*</span><input required maxLength={100} autoComplete="name" className="mt-2 w-full rounded-lg border border-white/10 bg-[#171717] px-3 py-2 text-sm font-normal normal-case tracking-normal text-white placeholder:text-gray-500" placeholder="Nombre para identificar el pedido" value={customerName} disabled={!!quote || paymentReceivedPending} onChange={event => { setCustomerName(event.target.value); invalidateQuote(); }} /></label>

        <fieldset className="space-y-2 border-0 p-0"><legend className="text-xs font-bold uppercase tracking-wider text-gray-300">Tipo de pedido</legend><div className="grid grid-cols-1 gap-2 sm:grid-cols-2"><button type="button" aria-pressed={consumptionType === 'PARA_SERVIR'} className={`pos-type-choice ${consumptionType === 'PARA_SERVIR' ? 'is-selected' : ''}`} onClick={() => {setConsumptionType('PARA_SERVIR'); setIsDelivery(false); setDeliveryAddress(''); setDeliveryFeeInput(''); invalidateQuote();}}><Utensils className="h-5 w-5"/><span><strong>Para servir</strong><small>Consumo en el local</small></span></button><button type="button" aria-pressed={consumptionType === 'PARA_LLEVAR'} className={`pos-type-choice ${consumptionType === 'PARA_LLEVAR' ? 'is-selected' : ''}`} onClick={() => {setConsumptionType('PARA_LLEVAR'); invalidateQuote();}}><ShoppingBag className="h-5 w-5"/><span><strong>Para llevar</strong><small>Pedido para llevar</small></span></button></div></fieldset>
        {consumptionType === 'PARA_LLEVAR' && <div className="space-y-3 rounded-xl border border-white/10 p-3">
          <label className="flex items-center gap-3 text-sm font-semibold text-gray-200"><input type="checkbox" className="h-4 w-4 accent-[#FACC15]" checked={isDelivery} disabled={!!quote || paymentReceivedPending} onChange={event => { const enabled = event.target.checked; setIsDelivery(enabled); if (!enabled) { setDeliveryAddress(''); setDeliveryFeeInput(''); } invalidateQuote(); }} />Este pedido es delivery</label>
          {isDelivery && <>
            <label className="block text-sm text-gray-300">Valor delivery (opcional)<ClpInput className="mt-1 w-full rounded-lg border border-white/10 bg-[#0D0D0D] p-3 text-white" placeholder="Ej.: 1.500" aria-label="Valor delivery en pesos chilenos" value={deliveryFeeInput} onValueChange={value => { setDeliveryFeeInput(value); invalidateQuote(); }}/></label>
            <label className="block text-sm text-gray-300">Dirección de entrega <span className="text-red-300">*</span><textarea required maxLength={250} rows={2} autoComplete="street-address" className="mt-1 w-full resize-y rounded-lg border border-white/10 bg-[#0D0D0D] p-3 text-white" placeholder="Calle, número, comuna y referencia" value={deliveryAddress} disabled={!!quote || paymentReceivedPending} onChange={event => { setDeliveryAddress(event.target.value); invalidateQuote(); }} /></label>
          </>}
        </div>}
        <div className={`pos-quote-sticky ${quote ? 'is-quoted' : ''}`}><span>{lines.length ? `${lines.reduce((count, line) => count + line.quantity, 0)} productos · ${consumptionType === 'PARA_SERVIR' ? 'Para servir' : 'Para llevar'}` : 'Agrega productos para cotizar'}</span><button type="button" disabled={!lines.length || busy || loadingCatalog || !draftLoaded || draftSaveStatus !== 'saved' || !!quote || paymentReceivedPending} onClick={() => void requestQuote()}>{busy && !quote ? 'Calculando…' : quote ? 'Cotización activa' : 'Cotizar'}</button></div>
        {quote && <div className="space-y-3 rounded-xl border border-white/10 p-4"><div className="flex justify-between font-bold"><span>Total</span><span>{formatPrice(quote.total_amount)}</span></div>{quote.is_delivery && <div className="flex justify-between text-sm text-gray-300"><span>Delivery</span><span>{quote.delivery_fee > 0 ? formatPrice(quote.delivery_fee) : 'Sin costo'}</span></div>}<p className="text-xs text-gray-400">Folio #{String(quote.shift_order_number).padStart(3, '0')}{!quote.offline_created ? ` · Válida hasta ${new Intl.DateTimeFormat('es-CL', {timeStyle:'short'}).format(new Date(quote.valid_until))}.` : ''}</p>{quote.requires_confirmation && <p className="text-sm text-amber-200">El catálogo cambió; confirma el precio actualizado antes de continuar.</p>}
          {quote.consumption_type === 'CONSUMO' ? <Alert severity="warning" action={<button type="button" className="rounded-lg bg-amber-300 px-4 py-2 font-bold text-black" onClick={() => void discardLegacyQuote()}>Descartar borrador antiguo</button>}>Esta cotización pertenece a un tipo de pedido retirado y no se puede confirmar.</Alert> : <><label className="block text-sm text-gray-300">Medio de pago<select className="mt-1 w-full rounded-lg border border-white/10 bg-[#0D0D0D] p-3 text-white" value={paymentMethod} onChange={e => updatePaymentMethod(e.target.value as PaymentMethod)}><option value="EFECTIVO">Efectivo</option><option value="TRANSBANK">Transbank (débito/crédito)</option><option value="TRANSFERENCIA">Transferencia</option></select></label>
          {paymentMethod === 'EFECTIVO' && <label className="block text-sm text-gray-300">Efectivo recibido (CLP)<ClpInput className="mt-1 w-full rounded-lg border border-white/10 bg-[#0D0D0D] p-3 text-white" placeholder="Ej.: 5.000" aria-label="Efectivo recibido en pesos chilenos" value={amountReceived} onValueChange={updateAmountReceived}/></label>}
          {!paymentReceivedPending && !preparedQuoteExpired && <button type="button" disabled={busy || pendingPaymentStatus !== 'saved'} onClick={() => void saveSale()} className="w-full rounded-xl bg-gradient-to-r from-[#DC2626] to-[#B91C1C] px-4 py-3 font-bold text-white disabled:opacity-50">{busy ? 'Guardando…' : 'Confirmar recepción del pago'}</button>}</>}
        </div>}
      </div>
    </fieldset>
    {offlineMode ? (
      <details className="pos-info-disclosure border-t border-white/10 pt-3">
        <summary>Ventas recientes <span className="pos-disclosure-meta">{offlineOrders.length} registros</span></summary>
        {!offlineOrders.length ? <p className="text-xs text-gray-500">Todavía no hay ventas registradas.</p> : <div className="space-y-2">{offlineOrders.map(order => { const cancelled = offlineCancellations.some(item => item.order_uuid === order.uuid); const total = order.items.reduce((sum, item) => sum + item.quantity * (item.unit_price + item.modifiers.reduce((extra, modifier) => extra + modifier.price_at_sale * modifier.quantity_per_unit, 0)), 0) + (order.delivery_fee ?? 0); return <div key={order.uuid} className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-[#0D0D0D] p-3"><div><p className="text-sm font-medium text-white">#{String(order.shift_order_number).padStart(3, '0')} · {formatPrice(total)} · {order.payment_method?.replace('_', ' ') ?? 'Sin pago registrado'}</p><p className="text-xs text-gray-500">{new Intl.DateTimeFormat('es-CL', {dateStyle:'short', timeStyle:'short'}).format(new Date(order.created_at))}</p></div><div className="flex items-center gap-2"><span className={`text-xs ${cancelled ? 'text-red-300' : 'text-emerald-300'}`}>{cancelled ? 'ANULADA' : 'COMPLETADA'}</span>{!cancelled && (order.consumption_type === 'CONSUMO' ? <button type="button" disabled={busy || syncingOfflineOrders} className="rounded-lg border border-red-500/30 px-3 py-2 text-xs text-red-200 hover:bg-red-950/40 disabled:opacity-40" onClick={() => void discardLegacyOfflineOrder(order)}>Retirar</button> : <button type="button" disabled={busy || syncingOfflineOrders} className="rounded-lg border border-red-500/30 px-3 py-2 text-xs text-red-200 hover:bg-red-950/40 disabled:opacity-40" onClick={() => void cancelOfflineOrder(order)}>Anular</button>)}</div></div>; })}</div>}
      </details>
    ) : <details className="pos-info-disclosure border-t border-white/10 pt-3">
      <summary>Ventas recientes <span className="pos-disclosure-meta">{orders.length} registros</span></summary>

      {!orders.length ? <p className="text-xs text-gray-500">Todavía no hay ventas registradas.</p> : <div className="space-y-2">{orders.map(order => <div key={order.uuid} className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-[#0D0D0D] p-3"><div><p className="text-sm font-medium text-white">#{String(order.shift_order_number).padStart(3, '0')} · {formatPrice(order.total_amount)} · {order.payment_method?.replace('_', ' ') ?? 'Sin pago registrado'}</p><p className="text-xs text-gray-500">{new Intl.DateTimeFormat('es-CL', {dateStyle:'short', timeStyle:'short'}).format(new Date(order.created_at))}</p>{order.status === 'ANULADA' && <p className="mt-1 text-xs text-red-200">Motivo de anulación: {order.cancellation_reason || 'Sin motivo informado'}</p>}</div><div className="flex items-center gap-2"><span className={`text-xs ${order.status === 'ANULADA' ? 'text-red-300' : 'text-emerald-300'}`}>{order.status === 'ANULADA' ? 'ANULADA' : 'COMPLETADA'}</span><button type="button" className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-2 text-xs font-semibold text-white transition hover:border-[#FACC15]/60 hover:text-[#FACC15]" onClick={() => setOrderDetail(order)}><ReceiptText aria-hidden="true" className="h-4 w-4"/>Ver detalle</button>{order.status === 'COMPLETADA' && order.shift_uuid === shiftUuid && <button type="button" disabled={busy} className="rounded-lg border border-red-500/30 px-3 py-2 text-xs text-red-200 hover:bg-red-950/40 disabled:opacity-40" onClick={() => void cancelOrder(order)}>Anular</button>}</div></div>)}</div>}
    </details>}
    {!!printJobs.length && <details className="pos-info-disclosure border-t border-white/10 pt-3">
      <summary>Impresiones recientes <span className="pos-disclosure-meta">{printJobs.length} comprobantes · este equipo</span></summary>
      <div className="mt-3 space-y-2">{printJobs.map(job => <div key={job.uuid} className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-[#0D0D0D] p-3"><div><p className="text-sm font-medium text-white">Venta #{String(job.shift_order_number).padStart(3, '0')} · {formatPrice(job.total_amount)}</p><p className="text-xs text-gray-500">{new Intl.DateTimeFormat('es-CL', {dateStyle: 'short', timeStyle: 'short'}).format(new Date(job.created_at))} · {job.print_error ? 'Impresión pendiente' : job.printed_at ? 'Enviada a impresora' : 'Pendiente de imprimir'}</p>{job.print_error && <p className="mt-1 text-xs text-amber-200">{job.print_error}</p>}</div><button type="button" disabled={printingJobUuid !== null} className="rounded-lg border border-white/15 px-3 py-2 text-xs font-semibold text-white hover:border-[#FACC15]/50 hover:text-[#FACC15] disabled:opacity-50" onClick={() => void printStoredJob(job, true)}>{printingJobUuid === job.uuid ? 'Enviando…' : 'Reimprimir'}</button></div>)}</div>
    </details>}
    {printNotice && <p role="status" className="rounded-lg border border-amber-400/20 bg-amber-950/20 px-3 py-2 text-xs text-amber-100">{printNotice}</p>}
    {orderDetail && <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/65 p-3 backdrop-blur-sm sm:p-6" onMouseDown={event => { if (event.target === event.currentTarget) setOrderDetail(null); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="pos-sale-detail-title" className="w-full max-w-xl overflow-hidden rounded-2xl border border-white/15 bg-[#171717] text-white shadow-2xl">
        <header className="flex items-start justify-between gap-4 border-b border-white/10 px-5 py-4 sm:px-6">
          <div><p className="text-xs font-bold uppercase tracking-[0.16em] text-[#FACC15]">Comprobante de venta</p><h2 id="pos-sale-detail-title" className="mt-1 font-heading text-xl font-bold">Venta #{String(orderDetail.shift_order_number).padStart(3, '0')}</h2><p className="mt-1 text-xs text-gray-400">{new Intl.DateTimeFormat('es-CL', {dateStyle: 'medium', timeStyle: 'short'}).format(new Date(orderDetail.created_at))}</p></div>
          <button type="button" aria-label="Cerrar detalle" className="rounded-lg border border-white/15 p-2 text-gray-300 transition hover:border-white/30 hover:text-white" onClick={() => setOrderDetail(null)}><X aria-hidden="true" className="h-4 w-4"/></button>
        </header>
        <div className="max-h-[min(70vh,620px)] space-y-5 overflow-y-auto px-5 py-5 sm:px-6">

          <div className="grid grid-cols-2 gap-3 text-sm"><div className="rounded-xl border border-white/10 bg-white/[0.03] p-3"><p className="text-xs text-gray-400">Tipo de pedido</p><p className="mt-1 font-semibold">{orderDetail.is_delivery ? 'Delivery' : orderDetail.consumption_type === 'PARA_SERVIR' ? 'Para servir' : orderDetail.consumption_type === 'PARA_LLEVAR' ? 'Para llevar' : 'Registro histórico'}</p></div><div className="rounded-xl border border-white/10 bg-white/[0.03] p-3"><p className="text-xs text-gray-400">Medio de pago</p><p className="mt-1 font-semibold">{orderDetail.payment_method?.replace('_', ' ') ?? 'Sin pago registrado'}</p></div></div>
          <p className="rounded-xl border border-white/10 bg-white/[0.03] p-3 text-sm"><span className="text-xs text-gray-400">Cliente</span><br/><strong>{orderDetail.customer_name || 'Sin nombre'}</strong></p>{orderDetail.is_delivery && <p className="rounded-xl border border-white/10 bg-white/[0.03] p-3 text-sm"><span className="text-xs text-gray-400">Dirección delivery</span><br/><strong>{orderDetail.delivery_address || 'Sin dirección registrada'}</strong></p>}
          <div><h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-gray-400">Productos</h3><div className="divide-y divide-white/10 rounded-xl border border-white/10 px-4">{orderDetail.items.map((item, index) => <article key={`${item.product_name}-${index}`} className="py-3"><div className="flex justify-between gap-4"><div><p className="text-sm font-semibold">{item.quantity} × {item.product_name}</p><p className="mt-0.5 text-xs text-gray-400">{formatPrice(item.unit_price)} c/u</p>{item.protein_choice && <p className="mt-1 text-sm font-bold text-amber-200">Proteína: {item.protein_choice}</p>}</div><p className="text-sm font-semibold">{formatPrice(item.line_total)}</p></div>{item.modifiers.length > 0 && <ul className="mt-2 space-y-1 pl-3 text-xs text-gray-400">{item.modifiers.map((modifier, modifierIndex) => <li key={`${modifier.modifier_name}-${modifierIndex}`}>• {modifier.modifier_name}{modifier.price_at_sale > 0 ? ` · ${formatPrice(modifier.price_at_sale)}` : ''}</li>)}</ul>}{item.notes && <p className="mt-2 rounded-md bg-white/[0.04] px-2.5 py-2 text-xs text-gray-300"><span className="font-semibold">Nota cocina:</span> {item.notes}</p>}</article>)}</div></div>
          <dl className="space-y-2 text-sm"><div className="flex justify-between text-gray-300"><dt>Subtotal</dt><dd>{formatPrice(orderDetail.subtotal)}</dd></div>{orderDetail.delivery_fee > 0 && <div className="flex justify-between text-gray-300"><dt>Despacho</dt><dd>{formatPrice(orderDetail.delivery_fee)}</dd></div>}<div className="flex justify-between border-t border-white/15 pt-3 text-base font-bold"><dt>Total</dt><dd>{formatPrice(orderDetail.total_amount)}</dd></div>{orderDetail.amount_paid !== null && <div className="flex justify-between text-gray-300"><dt>Recibido</dt><dd>{formatPrice(orderDetail.amount_paid)}</dd></div>}{orderDetail.change_given !== null && <div className="flex justify-between text-gray-300"><dt>Vuelto</dt><dd>{formatPrice(orderDetail.change_given)}</dd></div>}</dl>
          {orderDetail.status === 'ANULADA' && <p className="rounded-lg border border-red-500/25 bg-red-950/20 p-3 text-sm text-red-200"><span className="font-semibold">Anulada.</span> Motivo: {orderDetail.cancellation_reason || 'Sin motivo informado.'}</p>}
          {orderDetail.requires_review && <p className="rounded-lg border border-amber-400/25 bg-amber-950/20 p-3 text-xs text-amber-100">Venta offline sincronizada. Requiere revisión{orderDetail.review_reason ? `: ${orderDetail.review_reason}` : '.'}</p>}
        </div>
        <footer className="border-t border-white/10 px-5 py-3 text-right sm:px-6"><button type="button" className="rounded-lg bg-[#FACC15] px-4 py-2 text-sm font-bold text-black transition hover:brightness-105" onClick={() => setOrderDetail(null)}>Cerrar</button></footer>
      </section>
    </div>}
  </section>;
};
