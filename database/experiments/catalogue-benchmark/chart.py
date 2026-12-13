"""Render paired measurements from a completed benchmark evidence file."""
import argparse
import html
import json
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('evidence', type=Path)
parser.add_argument('output', type=Path)
args = parser.parse_args()
data = json.loads(args.evidence.read_text())
panels = []
for count, tier in data['stages'].items():
    if all('load' in tier.get(mode,{}) for mode in ('load','insert')):
        assert tier['load']['digests'] == tier['insert']['digests']
        panels.append((f'{count} products — load time in seconds',[
            (mode.upper(),sum(item['seconds'] for item in tier[mode]['load'].values()))
            for mode in ('insert','load')]))
    if 'queryMatrix' in tier:
        results=tier['queryMatrix']
        panels.append((f'{count} products — largest store browse median in milliseconds',[
            ('Baseline',results['baseline']['browse_1']['medianMs']),
            ('Candidate',results['newest']['browse_1']['medianMs'])]))
    for case, pair in tier.get('verifiedFilterPairs', {}).items():
        assert pair['matchingRows'] > 0
        panels.append((f'{count} products — {case} median in milliseconds',[
            ('Baseline',pair['baseline']['medianMs']),
            ('Candidate',pair['candidate']['medianMs'])]))
assert panels,'No complete comparable pairs in this evidence'
height=130*len(panels)+62
parts=[f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 760 {height}" role="img" aria-labelledby="title"><title id="title">Catalogue benchmark comparisons</title><rect width="760" height="{height}" fill="white"/>',
       '<g font-family="sans-serif" fill="#182536"><text x="22" y="32" font-size="22">Catalogue benchmark comparisons</text>']
for i,(title, samples) in enumerate(panels):
    y=66+i*130
    scale=max([duration for _,duration in samples]+[.001])
    parts.append(f'<text x="22" y="{y}" font-size="16">{html.escape(title)}</text>')
    for j,(label,duration) in enumerate(samples):
        row=y+23+30*j
        width=480*duration/scale
        color=('#406c91','#3e8669')[j]
        parts.append(f'<text x="22" y="{row+13}" font-size="14">{html.escape(label)}</text>'
                     f'<rect x="148" y="{row}" width="{width:.2f}" height="18" fill="{color}"/>'
                     f'<text x="{156+width:.2f}" y="{row+14}" font-size="13">{duration:.3f}</text>')
    parts.append(f'<line x1="148" x2="148" y1="{y+21}" y2="{y+75}" stroke="#182536"/>')
parts.append('</g></svg>')
with args.output.open('x') as f:
    f.write('\n'.join(parts)+'\n')
