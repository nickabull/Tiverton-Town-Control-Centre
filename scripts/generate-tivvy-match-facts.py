#!/usr/bin/env python3
"""Render the approved black/gold Wix match facts template from verified data.
Each fixture has a permanent dated page; no live feed or report-copy mutation.
"""
import html
import json
import re
from datetime import date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "data"
OUTPUT = ROOT / "match-facts"
TIVVY = "Tiverton Town"
TIVVY_ID = "6a0adf9eda5d0d0847a02400"
CSS = (ROOT / "scripts/match-facts-template.css").read_text()
LONDON = ZoneInfo("Europe/London")

def e(v):
    return html.escape(str(v if v is not None else ""), quote=True)

def club_key(v):
    return re.sub(r"[^a-z0-9]", "", re.sub(r"\b(?:football club|afc|fc)\b", "", v.lower()))

def crest(team):
    # Reuse the current club website's verified club-logo registry.
    source = (ROOT / "match-centre-expand-trial.html").read_text(encoding="utf-8")
    registry = source.split("CLUBS={", 1)[1].split("};", 1)[0]
    logos = dict(re.findall(r"([a-z0-9]+):'([^']+)'", registry))
    key = club_key(team)
    url = logos.get(key)
    if url:
        return f'<img src="https://static.wixstatic.com/media/{e(url)}" alt="{e(team)} crest" width="40" height="40">'
    # No invented image URL: an unknown crest is clearly labelled.
    return f'<span class="gold" aria-label="{e(team)} crest unavailable">{e(team)}</span>'

def number(v):
    m = re.fullmatch(r"(\d+)(?:\+(\d+))?", str(v or "0"))
    return int(m[1]) + int(m[2] or 0) if m else 0

def minute(v, event=None):
    raw = str(v if v is not None else "")
    if raw and raw.isdigit() and int(raw) > 90:
        raw = "90+" + str(int(raw)-90)
    return e(raw) + "′" if raw else ""

def short(v, known):
    v = str(v or "")
    p = v.split()
    if len(p) < 2: return v
    key = (p[0].lower(), p[-1].lower())
    return known.get(key, p[0]+" "+p[-1])

def player_row(p):
    bits = []
    if p.get("position") == "GK": bits.append('<b class="gold">🧤 GK</b>')
    if p.get("captain"): bits.append('<b class="gold">(C)</b>')
    if p.get("sub") and not p.get("used"): bits.append('<span>· unused</span>')
    if p.get("onMinute"): bits.append('<b class="on">▲ on '+minute(p["onMinute"])+'</b>')
    penalty = {str(g.get("minute")) for g in p.get("officialGoalEvents",[]) if "penalty" in str(g.get("type")).lower()} | set(map(str,p.get("penaltyMinutes",[])))
    for g in p.get("goalMinutes",[]): bits.append('⚽ <b class="goal">'+minute(g)+(' (pen)' if str(g) in penalty else '')+'</b>')
    for c in p.get("cards") or []:
        kind = str(c.get("type","")).lower()
        red = "red" in kind or "second_yellow" in kind
        bits.append(f'<b class="{"off" if red else "gold"}" aria-label="{"Sent off" if red else "Booked"} at {e(c.get("minute"))} minutes">■ {minute(c.get("minute"))}</b>')
    if p.get("offMinute"): bits.append('<b class="off">▼ off '+minute(p["offMinute"])+'</b>')
    return '<li>'+e(p.get("name"))+(' '+' '.join(bits) if bits else '')+'</li>'

def archive_posts(data):
    # Match by fixture identity, never by a moving live endpoint. Prefer the
    # captured archive with the most posts, then latest timestamp.
    match = str(data.get("sourceMatchUrl","")).rstrip("/").split("/")[-1].split("?")[0]
    candidates = []
    for f in (ROOT/"live/archive").glob(data["matchDate"]+"*/collector-*.json"):
        obj=json.loads(f.read_text())
        fixture=obj.get("officialFixture",{})
        if fixture.get("id")!=match or fixture.get("home")!=data["home"] or fixture.get("away")!=data["away"]: continue
        candidates.append((obj.get("clubX",{}).get("postsOnMatchDate",[]), obj.get("archivedAt","")))
    return max(candidates,key=lambda x:(len(x[0]),x[1]))[0] if candidates else []

def timeline(data, home_crest, away_crest, known, tivvy_id):
    items=[]
    opponent=data["opponent"]
    def add(order,label,body,when=""):
        items.append((order,when,f'<li class="ahi-event"><span class="ahi-minute">{e(label)}</span>{body}</li>'))
    for group, events in data["incidents"].items():
        if group not in {"goals","yellowCards","redCards","substitutions"}: continue
        for ev in events:
            n=number(ev.get("minute")); nlabel=minute(ev.get("minute"))
            # minute() returns only digits/plus/prime here, safe as text.
            tid=ev.get("teamId")
            team=TIVVY if tid==tivvy_id else opponent if tid and tivvy_id else "Team unconfirmed"
            name=e(short(ev.get("player"),known))
            if group=="goals":
                score=ev.get("score",{})
                body='<p class="goal"><b>⚽ GOAL'+(' (PEN)' if 'PENALTY' in str(ev.get("eventType")) else '')+'</b> · '+name+(' · '+e(score['home'])+'–'+e(score['away']) if 'home' in score and 'away' in score else '')+'</p>'
            elif group=="substitutions":
                body='<p class="on"><b>⇅ SUBSTITUTION</b></p><p class="on"><b>▲ ON · '+name+'</b></p><p class="off"><b>▼ OFF · '+e(short(ev.get("off"),known))+'</b></p>'
            else:
                red=group=="redCards"
                body=f'<p><b class="{"off" if red else "ahi-booking"}">■ {"RED CARD" if red else "YELLOW CARD"}</b> · {name}</p>'
            add(n,nlabel,'<div class="ahi-card ahi-sl"><div class="ahi-feed">Southern League · Official data</div><p class="ahi-team"><b>'+e(team)+'</b></p>'+body+'</div>')
    seen=set()
    for post in sorted(archive_posts(data),key=lambda p:p.get("createdAt",""),reverse=True):
        raw=str(post.get("text","")).strip()
        if not raw or raw.startswith("@"): continue
        lower=raw.lower()
        m=re.match(r"^(\d+)(?:\+(\d+))?\s*['’′]?",raw)
        if lower.startswith(("full time","full-time","fulltime","ft:")): n,label=1000,"FT"
        elif lower.startswith(("half time","half-time","halftime","ht:")): n,label=45.8,"HT"
        elif m:
            n=int(m[1])+int(m[2] or 0)
            label=m[1]+("+"+m[2] if m[2] else "")+"′"
            if "SECOND HALF KICK OFF" in raw: n=46
        else: continue # pre-match and undated replies are not match incidents
        key=(label,re.sub(r"[^a-z0-9]","",raw.split("\n\n")[0].lower()))
        if key in seen: continue
        seen.add(key)
        stamp=post.get("createdAt","")
        try: display=datetime.fromisoformat(stamp.replace("Z","+00:00")).astimezone(LONDON).strftime("%d/%m/%Y, %H:%M:%S")
        except ValueError: display=stamp
        media=""
        for im in post.get("media",[]):
            url=str(im.get("url",""))
            if im.get("type")=="photo" and url.startswith("https://pbs.twimg.com/"):
                media+=f'<img loading="lazy" src="{e(url)}" alt="{e(im.get("alt") or "Original club matchday graphic")}">'
        url=str(post.get("url",""))
        # FT is the complete original text + graphic, uncollapsed. Other posts
        # show actual headline and allow the original complete post to expand.
        if label=="FT":
            body='<p class="ahi-post">'+e(raw)+'</p>'+media
        else:
            body='<p class="ahi-post">'+e(raw.split("\n\n")[0])+'</p><div class="ahi-actions"><details class="ahi-full"><summary>READ FULL POST</summary><p>'+e(raw)+'</p>'+media+'</details></div>'
        if url.startswith("https://x.com/tivertontownfc/status/"):
            body+=f'<a class="ahi-link" href="{e(url)}" target="_blank" rel="noopener noreferrer">OPEN ON X ↗</a>'
        add(n,label,'<div class="ahi-card ahi-x"><div class="ahi-feed">𝕏 · Tiverton Town FC · Official club post</div><time datetime="'+e(stamp)+'">'+e(display)+'</time>'+body+'</div>',stamp)
    # Manual Facebook archived entries use the separately attributed source.
    f=SOURCE/("tivvy-manual-facebook-"+data["matchDate"]+".json")
    if f.exists():
        raw=json.loads(f.read_text())
        posts=raw if isinstance(raw,list) else raw.get("posts",[])
        for p in posts:
            txt=p.get("text","")
            m=re.match(r"^(\d+(?:\+\d+)?)",str(txt))
            if m: add(number(m[1]),minute(m[1]),'<div class="ahi-card ahi-fb"><div class="ahi-feed">Facebook · Manually archived</div><p class="ahi-post">'+e(txt)+'</p></div>',p.get("createdAt",""))
    score=data["score"]
    events=''.join(i[2] for i in sorted(items,key=lambda i:(i[0],i[1]),reverse=True))
    return '<details class="ahi"><summary>Explore the full match timeline</summary><div class="ahi-stage" role="region" tabindex="0" aria-label="As It Happened, latest first"><div class="ahi-head"><h2>AS IT HAPPENED</h2><span>FULL TIME · LATEST FIRST</span></div><div class="ahi-score">'+home_crest+' <span>'+e(data["home"])+'</span> <b>'+str(score["home"])+'–'+str(score["away"])+'</b> <span>'+e(data["away"])+'</span> '+away_crest+'</div><ol class="ahi-events">'+events+'</ol></div></details>'

def render(data):
    if data.get("verified") is not True or data.get("status")!="FullTime" or not data.get("lineupsVerified") or len(data.get("starters",[]))!=11: return None
    score=data.get("score",{})
    if not all(isinstance(score.get(k),int) and score[k]>=0 for k in ("home","away")) or TIVVY not in (data.get("home"),data.get("away")): return None
    goals=data.get("incidents",{}).get("goals",[])
    if len(goals)!=score["home"]+score["away"]: return None
    home=data["home"]==TIVVY
    known={}
    for p in data["starters"]+data.get("substitutes",[]):
        names=p["name"].split()
        known[(names[0].lower(),names[-1].lower())]=p["name"]
    ids={g.get("teamId") for g in goals if g.get("teamId")}
    tivvy_id=TIVVY_ID
    # Validate goal allocation against verified final score before rendering.
    our_goals=[g for g in goals if g.get("teamId")==tivvy_id]
    their_goals=[g for g in goals if g.get("teamId") and g.get("teamId")!=tivvy_id]
    if len(our_goals)!=score["home" if home else "away"] or len(their_goals)!=score["away" if home else "home"]: return None
    def scorers(gs):
        return ', '.join(e(short(g["player"],known))+' <b class="goal">'+minute(g["minute"])+(' (pen)' if "PENALTY" in g["eventType"] else '')+'</b>' for g in sorted(gs,key=lambda g:number(g["minute"]))) or "None"
    h,a=crest(data["home"]),crest(data["away"])
    hscore=f'<span class="score">{score["home"]}</span>' if home else str(score["home"])
    ascore=f'<span class="score">{score["away"]}</span>' if not home else str(score["away"])
    meta='<strong>Full time</strong>'
    if data.get("halfTime"): meta+=' · HT '+e(str(data["halfTime"]).replace("-","–"))
    if data.get("attendance") is not None: meta+=' · Attendance '+e(data["attendance"])
    if data.get("referee"): meta+=' · Referee '+e(data["referee"])
    fixture=date.fromisoformat(data["matchDate"]).strftime("%a %d %b %Y")+' · '+("Home" if home else "Away")+' · '+("Southern League Division One South" if data.get("competition")=="SLD1S" else str(data.get("competition","")))
    if data.get("kickoff"): fixture+=' · '+data["kickoff"]
    title=e(data["home"])+' '+hscore+'–'+ascore+' '+e(data["away"])
    official=data.get("sourceMatchUrl","")
    if not official.startswith(("https://www.southern-football-league.co.uk/","https://slc-www.southern-football-league.co.uk/")): return None
    buttons='<div class="buttons"><a class="button primary" href="https://www.tivertontownfc.uk/match-centre" target="_blank" rel="noopener">Open full Match Centre ↗</a><a class="button" href="'+e(official.replace("https://www.southern-","https://slc-www.southern-"))+'" target="_blank" rel="noopener">Official match record ↗</a></div>'
    return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+e(data["home"]+" "+str(score["home"])+"–"+str(score["away"])+" "+data["away"])+' | Tivvy match facts</title><style>'+CSS+'</style></head><body><section id="tivvy-match-facts" aria-label="'+e(data["home"]+" versus "+data["away"]+" match summary")+'"><div class="card"><div class="crests">'+h+a+'</div><p class="fixture">'+e(fixture)+'</p><h1>'+title+'</h1><p class="meta">'+meta+'</p><div class="columns"><div><h2>Starting XI</h2><ul>'+''.join(map(player_row,data["starters"]))+'</ul></div><div><h2>Substitutes</h2><ul>'+''.join(map(player_row,data.get("substitutes",[])))+'</ul><h3>Goalscorers</h3><p class="scorers"><strong>Tiverton:</strong> ⚽ '+scorers(our_goals)+'</p><p class="scorers"><strong>'+e(data["opponent"])+':</strong> ⚽ '+scorers(their_goals)+'</p></div></div>'+buttons+timeline(data,h,a,known,tivvy_id)+'</div></section></body></html>'

def main():
    OUTPUT.mkdir(exist_ok=True)
    for p in sorted(SOURCE.glob("tivvy-programme-postmatch-*.json")):
        data=json.loads(p.read_text())
        destination=OUTPUT/(data["matchDate"]+".html")
        # Preserve historical published artifacts before the canonical template
        # cutover; new fixtures and corrections after Boxing Day use it.
        if destination.exists() and data["matchDate"] < "2026-12-26": continue
        content=render(data)
        if content is None:
            print("SKIP incomplete or inconsistent match facts:",p);continue
        if not destination.exists() or destination.read_text()!=content:
            destination.write_text(content);print("GENERATED",destination)
if __name__=="__main__": main()
