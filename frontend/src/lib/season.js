// "winter-2027": the anime season a date falls in (January to March is
// winter, and so on), in UTC like the API's own season lists.
const NAMES = ['winter', 'winter', 'winter', 'spring', 'spring', 'spring', 'summer', 'summer', 'summer', 'fall', 'fall', 'fall'];

export function seasonKey(date) {
  return `${NAMES[date.getUTCMonth()]}-${date.getUTCFullYear()}`;
}
