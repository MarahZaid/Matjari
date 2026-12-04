import ApiStoreDirectory from "./ApiStoreDirectory";
import { Store, Shirt, House, Monitor, Sparkles, BookOpen, Gem, Dumbbell, Shapes } from "lucide-react";
import { useMarketplace } from "../platform/useMarketplace";
import { useSearchParams } from "react-router-dom";
import { apiMode } from "../services/api";
import { categories } from "../data/marketplace";
import { SearchBar, StoreCard, EmptyState } from "../components/Marketplace";
export default function Stores() { return apiMode ? <ApiStoreDirectory /> : <DemoStores />; }
function DemoStores() {
  const { stores, loading, error } = useMarketplace();
  const [params, setParams] = useSearchParams(),
    search = params.get("search") || "",
    category = params.get("category") || "",
    sort = params.get("sort") || "name",
    limit = Number(params.get("limit")) || 4,
    page = Math.max(1, Number.parseInt(params.get("page"), 10) || 1),
    pageSize = 8;
  const result = stores.filter(
    (s) =>
      (s.name + " " + s.description)
        .toLowerCase()
        .includes(search.toLowerCase()) &&
      (!category || s.category === category),
  ).sort((a,b) => sort === "newest" ? String(b.createdAt || b.created || "").localeCompare(String(a.createdAt || a.created || "")) : a.name.localeCompare(b.name));
  const currentPage = Math.min(page, Math.max(1, Math.ceil(result.length / pageSize)));
  function set(key, value) {
    const next = new URLSearchParams(params);
    value ? next.set(key, value) : next.delete(key);
    if (key !== "limit") next.delete("limit");
    if (key !== "page") next.delete("page");
    setParams(next, { replace: true });
  }
  return (
    <div className="container page store-directory">
      <div className="page-heading">
        <span className="eyebrow">INDEPENDENT SPIRIT. ENDLESS DISCOVERY.</span>
        <h1>Find your kind of store.</h1>
        <p>
          Meet the people and collections that make our marketplace special.
        </p>
      </div>
      <section className="directory-discovery" aria-label="Store categories"><h2 className="directory-category-heading">Browse</h2><div className="directory-categories"><button className={!category ? 'selected' : ''} aria-pressed={!category} onClick={() => set('category','')}><Store size={20} />All stores</button>{categories.map((name,i) => { const Icon=[Monitor,Shirt,House,Sparkles,Dumbbell,Shapes,BookOpen,Gem][i] || Shapes; return <button key={name} className={category===name ? 'selected' : ''} aria-pressed={category===name} onClick={() => set('category',name)}><Icon size={20} />{name}</button>; })}</div></section>
      <div className="directory-toolbar">
        <SearchBar
          value={search}
          onChange={(v) => set("search", v)}
          placeholder="Search stores…"
        />
        <label className="sort-label">
          Category
          <select
            value={category}
            onChange={(e) => set("category", e.target.value)}
          >
            <option value="">All categories</option>
            {[...new Set([...categories, ...stores.map(s => s.category)])].map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label><label className="sort-label">Sort by<select aria-label="Sort stores" value={sort} onChange={e => set('sort',e.target.value)}><option value="name">Name A–Z</option><option value="newest">Newest</option></select></label><button className="directory-clear" onClick={() => setParams({})}>Clear filters</button>
      </div>
      {loading && <p role="status">Loading stores…</p>}{error && <p role="alert">{error}</p>}<p className="results-count">{result.length} independent stores</p>
      {!loading && !error && (result.length ? (
        <div className="store-grid directory-grid">
          {(apiMode ? result.slice((currentPage - 1) * pageSize, currentPage * pageSize) : result.slice(0, limit)).map((s) => (
            <StoreCard key={s.id} store={s} />
          ))}
        </div>
      ) : (
        <EmptyState title="No stores found">
          <button className="button secondary" onClick={() => setParams({})}>
            Clear filters
          </button>
        </EmptyState>
      ))}
      {apiMode && result.length > pageSize && <div className="load-more"><button className="button secondary" disabled={currentPage <= 1} onClick={() => set("page",String(currentPage - 1))}>Previous</button><span> Page {currentPage} of {Math.ceil(result.length / pageSize)} </span><button className="button secondary" disabled={currentPage >= Math.ceil(result.length / pageSize)} onClick={() => set("page",String(currentPage + 1))}>Next</button></div>}
      {!apiMode && limit < result.length && (
        <div className="load-more">
          <button
            className="button secondary"
            onClick={() => set("limit", String(limit + 4))}
          >
            Discover more stores
          </button>
        </div>
      )}
    </div>
  );
}
