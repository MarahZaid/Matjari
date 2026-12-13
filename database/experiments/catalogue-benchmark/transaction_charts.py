"""Summarize actual P12 throughput and observed lock edges as SVG."""
import argparse
import html
import json
import math
import statistics
from collections import defaultdict
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('evidence', type=Path)
parser.add_argument('output', type=Path)
args = parser.parse_args()
events = [json.loads(line) for line in args.evidence.read_text().splitlines()]
rounds = defaultdict(list)
for event in events:
    if event['kind'] == 'worker-round' and not event['warmup'] and not event['correctness']:
        rounds[(event['layout'], event['method'])].append(event)
rates = {arm: [event['commitsPerSecond'] for event in events] for arm, events in rounds.items()}
edges = [e for e in events if e['kind']=='observed-wait']
assert len(rates) == 6 and all(len(samples) == 5 for samples in rates.values())
assert edges
maximum = max(statistics.median(samples) for samples in rates.values())
height = 160 + 30*(len(rates)+len(edges))
parts = [f'<svg xmlns="http://www.w3.org/2000/svg" width="920" height="{height}" viewBox="0 0 920 {height}">',
         f'<rect width="920" height="{height}" fill="white"/>',
         '<g font-family="sans-serif" font-size="15" fill="#17283e">',
         '<text x="20" y="30" font-size="22">Inventory transactions · measured results</text>',
         '<text x="20" y="60">Median commits per second, five measured rounds per arm</text>']
for i, ((layout,method), samples) in enumerate(rates.items()):
    y = 80+30*i
    median = statistics.median(samples)
    width = 430*median/maximum
    parts.append(f'<text x="20" y="{y+15}">{layout} / {method}</text>')
    parts.append(f'<rect x="190" y="{y}" width="{width:.2f}" height="17" fill="#356daf"/>')
    parts.append(f'<text x="{200+width:.2f}" y="{y+15}">{median:.1f}</text>')
start = 114 + 30*len(rates)
parts.append(f'<text x="20" y="{start}">Observed wait edges in execution order · local elapsed clock</text>')
for i,event in enumerate(edges):
    wait = event['waits'][0]
    label = html.escape(f"#{event['seq']} +{event['ms']:.1f} ms {event['id']}    {event['waiter']} → "
                        f"{event['blocker']}    {wait['table_name']}.{wait['index_name']}    "
                        f"{wait['waiting_mode']} / {wait['blocking_mode']}")
    parts.append(f'<text x="20" y="{start+27+30*i}">{label}</text>')
parts.append('</g></svg>')
with args.output.open('x') as file:
    file.write('\n'.join(parts)+'\n')

for (layout, method), samples in rounds.items():
    latencies = sorted(point['latencyMs'] for sample in samples for point in sample['results'])
    percentiles = {f'p{p}': round(latencies[math.ceil(p*len(latencies)/100)-1], 3) for p in (50, 95, 99)}
    counts = {key: sum(sample['counts'][key] for sample in samples) for key in samples[0]['counts']}
    print(json.dumps({'layout': layout, 'method': method, 'samples': len(latencies),
                      'medianCommitsPerSecond': round(statistics.median(rates[layout,method]), 3),
                      'latencyMs': percentiles, 'counts': counts}))
