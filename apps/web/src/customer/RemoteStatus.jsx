export default function RemoteStatus({ result, onRetry }) {
    if (result.loading) return <p role="status">Loading…</p>;
    if (!result.error) return null;
    return <div className="alert"><p role="alert">{result.error}</p>{onRetry && <button onClick={onRetry}>Retry</button>}</div>;
}
