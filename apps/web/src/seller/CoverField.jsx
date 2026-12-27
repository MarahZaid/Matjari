import { useState } from 'react';
import { ImageUp, Trash2, Undo2 } from 'lucide-react';
import StoreCover from '../components/StoreCover';
import { coverTypes } from '../services/coverFile.js';

export default function CoverField({ cover, store, revision, disabled }) {
  const [saved, setSaved] = useState('loading');
  const { file, url, removed, error, small } = cover, custom = Boolean(store) && saved === 'custom';
  const status = file ? 'New image, not saved yet' : removed ? 'Your image will be removed when you save' : !store ? 'Default cover for the category' : { custom: 'Your image', default: 'Default cover', loading: 'Checking…', error: 'Could not check the current cover' }[saved];
  return <div className="cover-field" role="group" aria-label="Cover image">
    <div className="cover-field-heading"><strong>Cover image</strong><span role="status">{status}</span></div>
    {file ? <div className="cover-preview"><img src={url} alt="Preview of the new cover" /></div>
      : store && <StoreCover key={revision} store={store} revision={revision} privateAccess useDefault={removed} onStatus={setSaved} className="cover-preview" />}
    <div className="cover-actions">
      <label className="button secondary"><ImageUp size={18} aria-hidden="true" />{file || (custom && !removed) ? 'Replace image' : 'Upload image'}
        <input className="sr-only" type="file" accept={coverTypes.join(',')} disabled={disabled} aria-describedby="cover-help" onChange={event => { cover.choose(event.target.files[0]); event.target.value = ''; }} /></label>
      {file || removed ? <button type="button" className="button secondary" disabled={disabled} onClick={cover.reset}><Undo2 size={18} aria-hidden="true" />{removed ? 'Keep my image' : 'Discard new image'}</button>
        : custom && <button type="button" className="button secondary admin-link-danger" disabled={disabled} onClick={cover.remove}><Trash2 size={18} aria-hidden="true" />Remove image</button>}
      {file && <span className="cover-name" title={file.name}>{file.name}</span>}
    </div>
    <p className="cover-help" id="cover-help">JPEG, PNG or WebP, up to 5 MB. Images are cropped from the centre to a 16:9 shape; 1200 × 675 pixels or larger looks sharpest.</p>
    {small && <p className="cover-help">This image is smaller than that and may look soft on large screens.</p>}
    {error && <p role="alert" className="seller-error">{error}</p>}
  </div>;
}
