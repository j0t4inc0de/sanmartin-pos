import type { CartItem } from '../types';
import { formatPriceCLP, RESTAURANT_INFO } from './businessHours';

export function buildWhatsAppOrderUrl({
  cartItems, subtotal, deliveryType, customerName = '', customerAddress: address = '', customerNotes: notes = '',
}: {
  cartItems: CartItem[];
  subtotal: number;
  deliveryType: 'pickup' | 'delivery';
  customerName?: string;
  customerAddress?: string;
  customerNotes?: string;
}) {
    let message = `¡Hola Food Truck San Martín! 🍔🔥\nQuiero hacer el siguiente pedido:\n\n`;

    cartItems.forEach((item) => {
      message += `• ${item.quantity}x ${item.name} (${formatPriceCLP(item.price * item.quantity)})\n`;
      for (const extra of item.selectedExtras ?? []) message += '  + ' + extra.name + '\n';
      if (item.notes?.trim()) message += '  ' + item.notes.trim() + '\n';
    });

    message += `\n💰 *Total del Pedido:* ${formatPriceCLP(subtotal)}\n`;
    message += `🛵 *Modalidad:* ${
      deliveryType === 'delivery' ? 'Delivery a Domicilio (Puente Alto)' : 'Retiro en Food Truck (Gabriela Oriente #01216)'
    }\n`;

    if (customerName.trim()) {
      message += `👤 *Cliente:* ${customerName.trim()}\n`;
    }

    if (deliveryType === 'delivery') {
      message += `📍 *Dirección de Entrega:* ${address.trim() || 'Por coordinar por este chat'}\n`;
    }

    if (notes.trim()) {
      message += `📝 *Observaciones/Notas:* ${notes.trim()}\n`;
    }

    message += `\n¿Me confirman disponibilidad y tiempo estimado de entrega/retiro? ¡Muchas gracias!`;

    const encodedMessage = encodeURIComponent(message);
    return `https://wa.me/${RESTAURANT_INFO.whatsappNumber}?text=${encodedMessage}`;
}
