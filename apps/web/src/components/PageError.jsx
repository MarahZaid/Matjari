import { Component } from 'react';

// Last resort when a page cannot load or render, so the visitor never faces a blank screen.
export default class PageError extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return <main id="main" className="container page"><section className="empty-state" role="alert">
      <h1>This page could not be opened</h1><p>Check your connection, then reload to try again.</p>
      <button className="button" onClick={() => window.location.reload()}>Reload page</button>
    </section></main>;
  }
}
