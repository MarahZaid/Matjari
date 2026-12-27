import { Empty, PageHeading } from '../ui/kit';
export default function Unfinished({ title }) {
  return <><PageHeading title={title} /><section className="seller-card"><Empty title="Not part of the demo" text="This page works with the live service. The sample data has nothing to show here." /></section></>;
}
