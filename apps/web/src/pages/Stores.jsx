import { useSearchParams } from "react-router-dom";
import ApiStoreDirectory from "./ApiStoreDirectory";
import { useMarketplace } from "../platform/useMarketplace";
import { apiMode } from "../services/api";
import { SearchBar, StoreCard, EmptyState } from "../components/Marketplace";
export default function Stores() { return apiMode ? <ApiStoreDirectory /> : <DemoStores />; }
function DemoStores() {
  const { stores } = useMarketplace();
  const [params, setParams] = useSearchParams(),
    search = params.get("search") || "",
    category = params.get("category") || "",
    sort = params.get("sort") || "name",
    limit = Number(params.get("limit")) || 8;
  const result = stores.filter(
    (s) =>
      (s.name + " " + s.description).toLowerCase().includes(search.toLowerCase()) &&
      (!category || s.category === category),
  ).sort((a, b) => sort === "newest" ? String(b.createdAt || b.created || "").localeCompare(String(a.createdAt || a.created || "")) : a.name.localeCompare(b.name));
  function set(key, value) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    if (key !== "limit") next.delete("limit");
    setParams(next, { replace: true });
  }
  return (
    <div className="container page">
      <div className="page-heading"><h1>{category ? `${category} stores` : 'All stores'}</h1><p>Every store sells and ships its own products.</p></div>
      <div className="directory-toolbar">
        <SearchBar value={search} onChange={(v) => set("search", v)} placeholder="Search stores…" />
        <label className="sort-label">Sort by<select aria-label="Sort stores" value={sort} onChange={e => set('sort', e.target.value)}><option value="name">Name A–Z</option><option value="newest">Newest</option></select></label>
        {(search || category || sort !== 'name') && <button className="directory-clear" onClick={() => setParams({})}>Clear filters</button>}
      </div>
      <p className="results-count"><span><strong>{result.length}</strong> {result.length === 1 ? 'store' : 'stores'}</span></p>
      {result.length ? <div className="store-grid">{result.slice(0, limit).map(s => <StoreCard key={s.id} store={s} />)}</div>
        : <EmptyState title="No stores found"><button onClick={() => setParams({})}>Clear filters</button></EmptyState>}
      {limit < result.length && <div className="load-more"><button onClick={() => set("limit", String(limit + 8))}>Show more stores</button></div>}
    </div>
  );
}
