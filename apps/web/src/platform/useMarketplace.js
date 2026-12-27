import { usePlatform } from './context';
import { publicStores, publicProducts } from './selectors';
import { apiMode } from '../services/api';
// Demo catalogue only. With an API, each page requests exactly what it shows.
const none = { stores: [], products: [] };
export function useMarketplace() {
  const { data } = usePlatform();
  return apiMode ? none : { stores: publicStores(data), products: publicProducts(data) };
}
