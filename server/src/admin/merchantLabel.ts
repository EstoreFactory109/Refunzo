/** "SellerName (PartnerId)", or just the partner id when the token has no seller name (fix ADMIN_QUIRKS 18: it read " (PartnerId)"). */
export const merchantLabel = (sellerName: string | null | undefined, partnerId: string): string =>
  sellerName && sellerName.trim() !== '' ? `${sellerName} (${partnerId})` : partnerId;
