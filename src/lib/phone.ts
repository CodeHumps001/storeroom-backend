export function normalizeGhanaPhone(value: unknown): string | null {
  if (typeof value !== "string") return null;

  let digits = value.trim().replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  const localNumber = (digits.startsWith("233") ? digits.slice(3) : digits)
    .replace(/^0+/, "");

  return /^\d{9}$/.test(localNumber) ? `+233${localNumber}` : null;
}
