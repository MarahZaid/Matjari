import { usePlatform } from './context';
import { publicStores, publicProducts } from './selectors';
import { usePublicStores } from './publicStoresContext';
import { apiMode } from '../services/api';
export function useMarketplace() {
  const { data } = usePlatform();
  const live = usePublicStores();
  return apiMode ? { ...live, products: [] } : { stores: publicStores(data), products: publicProducts(data), loading: false, error: '' };
}
