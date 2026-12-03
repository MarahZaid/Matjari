import { createContext, useContext } from 'react';
export const PublicStoresContext = createContext({ stores: [], loading: false, error: '' });
export const usePublicStores = () => useContext(PublicStoresContext);
