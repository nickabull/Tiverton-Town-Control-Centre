"""Regression for the canonical black match facts UI (run from any cwd)."""
import importlib.util,json
from pathlib import Path
root=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location("facts",root/"scripts/generate-tivvy-match-facts.py")
g=importlib.util.module_from_spec(spec);spec.loader.exec_module(g)
load=lambda day:json.loads((root/f"data/tivvy-programme-postmatch-{day}.json").read_text())
for day,score,attendance in [("20261226",'<span class="score">3</span>–2',632),("20261219",'3–<span class="score">2</span>',267)]:
    data=load(day)
    h=g.render(data)
    assert h and score in h and h.count('class="score"')==1
    assert 'Attendance '+str(attendance) in h
    assert 'class="crests"' in h and 'Explore the full match timeline' in h
    assert 'class="ahi-stage"' in h and 'Official match record' in h
    if day=="20261226":
        assert 'Full time here at an absolute soaking' in h
        assert 'HaeGL9-WUAET6pd.jpg' in h
        assert h.index('Full time here at an absolute soaking') < h.index('WHAT A SAVE')
    data["lineupsVerified"]=False
    assert g.render(data) is None
print("Black-box regression PASS")
