// Boxing Day 2026: captured source timestamps/minutes and public club-post text.
// Run from the repo root: node tests/test-tv-timeline-order.cjs
const fs=require("node:fs");
const path=require("node:path");
const assert=require("node:assert/strict");
const fixture={
  "matchday": {
    "featured": {
      "events": [
        {
          "minute": 10,
          "phase": "FirstHalf",
          "eventType": "FIRST_YELLOW_CARD",
          "createdAt": "2026-12-26T12:13:08.300Z",
          "teamId": "6a0adf9eda5d0d0847a02441",
          "person": {
            "name": "Finley James Rooke"
          }
        },
        {
          "minute": 11,
          "phase": "FirstHalf",
          "eventType": "GOAL",
          "createdAt": "2026-12-26T12:13:08.300Z",
          "teamId": "6a0adf9eda5d0d0847a02400",
          "person": {
            "name": "Dan Koita"
          }
        },
        {
          "minute": 27,
          "phase": "FirstHalf",
          "eventType": "GOAL",
          "createdAt": "2026-12-26T12:29:08.193Z",
          "teamId": "6a0adf9eda5d0d0847a02441",
          "person": {
            "name": "Bailey Jai Kempster"
          }
        },
        {
          "minute": 29,
          "phase": "FirstHalf",
          "eventType": "FIRST_YELLOW_CARD",
          "createdAt": "2026-12-26T12:32:08.692Z",
          "teamId": "6a0adf9eda5d0d0847a02400",
          "person": {
            "name": "Owen Howe"
          }
        },
        {
          "minute": 42,
          "phase": "FirstHalf",
          "eventType": "GOAL_FROM_PENALTY",
          "createdAt": "2026-12-26T12:44:08.374Z",
          "teamId": "6a0adf9eda5d0d0847a02441",
          "person": {
            "name": "Bailey Jai Kempster"
          }
        },
        {
          "minute": 48,
          "phase": "FirstHalf",
          "eventType": "FIRST_YELLOW_CARD",
          "createdAt": "2026-12-26T13:06:08.312Z",
          "teamId": "6a0adf9eda5d0d0847a02441",
          "person": {
            "name": "Archie Reay"
          }
        },
        {
          "minute": 49,
          "phase": "SecondHalf",
          "eventType": "SECOND_YELLOW_CARD",
          "createdAt": "2026-12-26T13:07:08.613Z",
          "teamId": "6a0adf9eda5d0d0847a02441",
          "person": {
            "name": "Finley James Rooke"
          }
        },
        {
          "minute": 50,
          "phase": "SecondHalf",
          "eventType": "GOAL_FROM_PENALTY",
          "createdAt": "2026-12-26T13:08:08.346Z",
          "teamId": "6a0adf9eda5d0d0847a02400",
          "person": {
            "name": "Owen Howe"
          }
        },
        {
          "minute": 55,
          "phase": "SecondHalf",
          "eventType": "SUBSTITUTION",
          "createdAt": "2026-12-26T13:14:08.771Z",
          "teamId": "6a0adf9eda5d0d0847a02441",
          "person": {
            "name": "Preston Troy Dean Hopwood"
          },
          "personOff": {
            "name": "Harvey Francis Dorothy"
          }
        },
        {
          "minute": 67,
          "phase": "SecondHalf",
          "eventType": "SUBSTITUTION",
          "createdAt": "2026-12-26T13:25:08.350Z",
          "teamId": "6a0adf9eda5d0d0847a02441",
          "person": {
            "name": "Aiden Lee Horne"
          },
          "personOff": {
            "name": "Charlie Thomas Bateson"
          }
        },
        {
          "minute": 70,
          "phase": "SecondHalf",
          "eventType": "SUBSTITUTION",
          "createdAt": "2026-12-26T13:28:01.720Z",
          "teamId": "6a0adf9eda5d0d0847a02400",
          "person": {
            "name": "Ryan Richard Keates"
          },
          "personOff": {
            "name": "Owen Howe"
          }
        },
        {
          "minute": 79,
          "phase": "SecondHalf",
          "eventType": "FIRST_YELLOW_CARD",
          "createdAt": "2026-12-26T13:37:01.821Z",
          "teamId": "6a0adf9eda5d0d0847a02441",
          "person": {
            "name": "Calum Thomas"
          }
        },
        {
          "minute": 80,
          "phase": "SecondHalf",
          "eventType": "RED_CARD",
          "createdAt": "2026-12-26T13:39:02.044Z",
          "teamId": "6a0adf9eda5d0d0847a02400",
          "person": {
            "name": "Louie Slough"
          }
        },
        {
          "minute": 86,
          "phase": "SecondHalf",
          "eventType": "SECOND_YELLOW_CARD",
          "createdAt": "2026-12-26T13:44:02.217Z",
          "teamId": "6a0adf9eda5d0d0847a02441",
          "person": {
            "name": "Calum Thomas"
          }
        },
        {
          "minute": 87,
          "phase": "SecondHalf",
          "eventType": "SUBSTITUTION",
          "createdAt": "2026-12-26T13:45:01.805Z",
          "teamId": "6a0adf9eda5d0d0847a02441",
          "person": {
            "name": "James Robert Richards"
          },
          "personOff": {
            "name": "Bailey Jai Kempster"
          }
        },
        {
          "minute": 90,
          "phase": "SecondHalf",
          "eventType": "GOAL",
          "createdAt": "2026-12-26T13:49:03.885Z",
          "teamId": "6a0adf9eda5d0d0847a02400",
          "person": {
            "name": "Dan Koita"
          }
        },
        {
          "minute": 92,
          "phase": "SecondHalf",
          "eventType": "SUBSTITUTION",
          "createdAt": "2026-12-26T13:50:02.216Z",
          "teamId": "6a0adf9eda5d0d0847a02400",
          "person": {
            "name": "Toby Stephens"
          },
          "personOff": {
            "name": "Evander Marvin Grubb"
          }
        },
        {
          "minute": 94,
          "phase": "SecondHalf",
          "eventType": "SUBSTITUTION",
          "createdAt": "2026-12-26T13:52:01.684Z",
          "teamId": "6a0adf9eda5d0d0847a02400",
          "person": {
            "name": "Finn Roberts"
          },
          "personOff": {
            "name": "Louis Jagger Cane"
          }
        }
      ]
    }
  },
  "x": {
    "posts": [
      {
        "id": "2136824785992626611",
        "createdAt": "2026-12-26T14:01:43.000Z",
        "text": "Full time here at an absolute soaking Slee Blackwell Solicitors Stadium and we are VICTORIOUS!!!!\n\nBoxing Day Derby. 3 Red Cards. 5 goals. Koita last minute derby day winner AGAIN. Definition of Box Office 🍿\n\nWhat an absolute cracking game! 💛 https://t.co/29qQtCqZLI",
        "media": [
          {
            "type": "photo"
          },
          {
            "type": "video"
          }
        ]
      },
      {
        "id": "2136822481230975014",
        "createdAt": "2026-12-26T13:52:34.000Z",
        "text": "90+3 WHAT A SAVE!!! 🧤\n\nSmith with an absolute fantastic save! Sliding away from the ball, he still manages to fly down to his right and gather the ball!\n\n🟡TIVVY⚫️ 3-2 🟢 @WillandRovers🟢\n\n|#OneTivvy| @sleeblackwell | @DiamondTiverton | @VX3apparel | @SouthernLeague1 |",
        "media": []
      },
      {
        "id": "2136821867562340561",
        "createdAt": "2026-12-26T13:50:08.000Z",
        "text": "90+1' ABSOLUTE SCENES!!!! KOOOOITTTAAAA\n\nKoita has bagged his brace after an absolute scramble! Come on!!!¡\n\n🟡TIVVY⚫️ 3-2 🟢 @WillandRovers 🟢\n\n|#OneTivvy| @sleeblackwell | @DiamondTiverton | @VX3apparel | @SouthernLeague1 |",
        "media": []
      },
      {
        "id": "2136821116995870768",
        "createdAt": "2026-12-26T13:47:09.000Z",
        "text": "90' \n\nThe referee has indicated a minimum of 5 additonal minutes\n\n🟡TIVVY⚫️ 2-2 🟢 @WillandRovers 🟢\n\n|#OneTivvy| @sleeblackwell | @DiamondTiverton | @VX3apparel | @SouthernLeague1 |",
        "media": []
      },
      {
        "id": "2136820474499809338",
        "createdAt": "2026-12-26T13:44:35.000Z",
        "text": "86' 🟥 Red card\n\nThomas has now been given his marching orders after he brings down Keates.\n\nWilland down to 9\n\n🟡TIVVY⚫️ 2-2 🟢 @WillandRovers 🟢\n\n|#OneTivvy| @sleeblackwell | @DiamondTiverton | @VX3apparel | @SouthernLeague1 |",
        "media": []
      },
      {
        "id": "2136819196784730136",
        "createdAt": "2026-12-26T13:39:31.000Z",
        "text": "81' 🟥 Red Card\n\nSlough has been given his marching orders after a tangle of legs with Horne. \n\nWilland with a dangerous free kick.\n\nFree kick taken and sails over the bar.\n\n🟡TIVVY⚫️ 2-2 🟢 @WillandRovers 🟢\n\n|#OneTivvy| @sleeblackwell | @DiamondTiverton | @VX3apparel |",
        "media": []
      },
      {
        "id": "2136817580820119625",
        "createdAt": "2026-12-26T13:33:06.000Z",
        "text": "75' 🟨Booking\n\nThe Willand manager has had his name taken after his protest. \n\n🟡TIVVY⚫️ 2-2 🟢 @WillandRovers 🟢\n\n|#OneTivvy| @sleeblackwell | @DiamondTiverton | @VX3apparel | @SouthernLeague1 |",
        "media": []
      },
      {
        "id": "2136816327117422644",
        "createdAt": "2026-12-26T13:28:07.000Z",
        "text": "70' Substitution \n\n↩️No.19 Howe\n↪️No.30 Keates\n\n🟡TIVVY⚫️ 2-2 🟢 @WillandRovers 🟢\n\n|#OneTivvy| @sleeblackwell | @DiamondTiverton | @VX3apparel | @SouthernLeague1 |",
        "media": []
      },
      {
        "id": "2136815886128255446",
        "createdAt": "2026-12-26T13:26:22.000Z",
        "text": "@WillandRovers @sleeblackwell @DiamondTiverton @VX3apparel @SouthernLeague1 https://t.co/tKw4W8AOhS",
        "media": [
          {
            "type": "animated_gif"
          }
        ]
      },
      {
        "id": "2136815656158773344",
        "createdAt": "2026-12-26T13:25:27.000Z",
        "text": "68'\n\nA mixed reaction from the spectators as Horne enters the field of play. \n\n🟡TIVVY⚫️ 2-2 🟢 @WillandRovers 🟢\n\n|#OneTivvy| @sleeblackwell | @DiamondTiverton | @VX3apparel | @SouthernLeague1 |",
        "media": []
      },
      {
        "id": "2136813663046517171",
        "createdAt": "2026-12-26T13:17:32.000Z",
        "text": "59'\n\nTivvy certainly piling on the pressure. It's just been attack after attack! \n\nPitch has become a new version of strictly come dancing, players sliding everyone.\n\n🟡TIVVY⚫️ 2-2 🟢 @WillandRovers 🟢\n\n|#OneTivvy| @sleeblackwell | @DiamondTiverton | @VX3apparel |",
        "media": []
      },
      {
        "id": "2136811862763184195",
        "createdAt": "2026-12-26T13:10:22.000Z",
        "text": "52' HOOWWEEEE!\n\nHowe equalises from the spot! Come on!!! 💛\n\n🟡TIVVY⚫️ 2-2 🟢 @WillandRovers🟢\n\n|#OneTivvy| @sleeblackwell | @DiamondTiverton | @VX3apparel | @SouthernLeague1 | https://t.co/E8AQ4KrGEq",
        "media": [
          {
            "type": "video"
          }
        ]
      },
      {
        "id": "2136811025038987572",
        "createdAt": "2026-12-26T13:07:03.000Z",
        "text": "50' 🟥 RED CARD.\n\nROOKE has been given his marching orders and concedes a penalty \n\n🟡TIVVY⚫️ 1-2 🟢 @WillandRovers\n🟢\n\n|#OneTivvy| @sleeblackwell | @DiamondTiverton | @VX3apparel | @SouthernLeague1 |",
        "media": []
      },
      {
        "id": "2136809788168163349",
        "createdAt": "2026-12-26T13:02:08.000Z",
        "text": "45' SECOND HALF KICK OFF!\n\nHere we go for the second half!\n\nCome on you Yellows! 💛\n\n🟡TIVVY⚫️ 1-2 🟢 @WillandRovers 🟢\n\n|#OneTivvy| @sleeblackwell | @DiamondTiverton | @VX3apparel | @SouthernLeague1 |",
        "media": []
      },
      {
        "id": "2136807378544652605",
        "createdAt": "2026-12-26T12:52:33.000Z",
        "text": "Half-time here at an all of a sudden very wet and windy Slee Blackwell Solicitors Stadium. The visitors with the lead but Tivvy certainly not out of this. 💛\n\nAll to play for in the second half 💛\n\n|#OneTivvy| @sleeblackwell | @DiamondTiverton | @VX3apparel | @SouthernLeague1 | https://t.co/PqKKCXuDUF",
        "media": [
          {
            "type": "photo"
          }
        ]
      },
      {
        "id": "2136807131592433956",
        "createdAt": "2026-12-26T12:51:34.000Z",
        "text": "Half-time here at an all of a sudden very wet and windy Slee Blackwell Solicitors Stadium. The visitors with the lead but Tivvy certainly not out of this. \n\nAll to play for in the second half! https://t.co/n2jWTL1WNm",
        "media": [
          {
            "type": "photo"
          }
        ]
      },
      {
        "id": "2136806313866793195",
        "createdAt": "2026-12-26T12:48:19.000Z",
        "text": "45' \n\nMy word, the Heavens really have opened. As we are approach the half-time mark. \n\nThe referee has indicated a minimum of 2 additional minutes\n\n🟡TIVVY⚫️ 1-2 🟢 @WillandRovers🟢\n\n|#OneTivvy| @sleeblackwell | @DiamondTiverton | @VX3apparel | @SouthernLeague1 |",
        "media": []
      },
      {
        "id": "2136805404348711202",
        "createdAt": "2026-12-26T12:44:42.000Z",
        "text": "43' Goal\n\nThe visitors are awarded a penalty and Kempster tucks the ball home.\n\n🟡TIVVY⚫️ 1-2 🟢 @WillandRovers 🟢\n\n|#OneTivvy| @sleeblackwell | @DiamondTiverton | @VX3apparel | @SouthernLeague1 |",
        "media": []
      },
      {
        "id": "2136801866612605223",
        "createdAt": "2026-12-26T12:30:39.000Z",
        "text": "28' Goal\n\nFormer Yellows player Kempster has equalised after a brilliant through ball is played to him, rounds Smith and fires into the far corner. \n\n🟡TIVVY⚫️ 1-1 🟢 @WillandRovers 🟢\n\n|#OneTivvy| @sleeblackwell | @DiamondTiverton | @VX3apparel | @SouthernLeague1 |",
        "media": []
      },
      {
        "id": "2136798669810610384",
        "createdAt": "2026-12-26T12:17:57.000Z",
        "text": "12' KKOOOIITTTTTTAAAAAA!!!!!!\n\nHere we go! Koita has opened the scoring with a superb low driven shot into the far corner. Grubb with a lovely spin and a lay off to create the goal. \n\n🟡Tivvy⚫️ 1-0 🟢 @WillandRovers 🟢\n\n|#OneTivvy| @sleeblackwell | @DiamondTiverton | @VX3apparel",
        "media": []
      },
      {
        "id": "2136794510155759790",
        "createdAt": "2026-12-26T12:01:25.000Z",
        "text": "00' KICK OFF!\n\nHERE WE GO!!!! https://t.co/nJ5brlu1kb",
        "media": [
          {
            "type": "photo"
          }
        ]
      },
      {
        "id": "2136780802524684443",
        "createdAt": "2026-12-26T11:06:57.000Z",
        "text": "📝 𝗟𝗜𝗡𝗘𝗨𝗣 📝 \n\nYour Yellow Army for this afternoon’s battle 🤜\n\nThank you to Paul Orchard who is today’s match sponsor 🤝 \n\n#OneTivvy https://t.co/4VNJqqjfon",
        "media": [
          {
            "type": "photo"
          }
        ]
      }
    ]
  }
};
for(const filename of ["tivvy-live-tv.html","tivvy-live-tv-compat.html"]){
 const html=fs.readFileSync(path.join(__dirname,"..",filename),"utf8");
 for(const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)){if(!m[1].includes("src=")&&m[2].trim())new Function(m[2]);}
 const kind=html.match(/function kind\(e\)\{[^\n]+\}/)[0],type=html.match(/function type\(e\)\{[^\n]+\}/)[0];
 const block=html.slice(html.indexOf("function isHalfTimePost"),html.indexOf("function incidentNode"));
 const fn=new Function("payload",`const date="2026-12-26",config={kickoff:"12:00"},manualFacebookPosts=[],demoMode=false,focusMinute=null,grubbReplay=false;const safeGet=(o,...ks)=>ks.reduce((x,k)=>x&&x[k],o),orDefault=(a,b)=>a==null?b:a,matchday={londonDate:d=>d.toISOString().slice(0,10)};\n${kind}\n${type}\n${block}\nreturn {groups:timelineGroups(),kind};`);
 const {groups,kind:classify}=fn(fixture);
 const has=(g,id)=>g.items.some(i=>i.kind==="post"&&i.post.id===id);
 const goal=groups.find(g=>g.items.some(i=>i.kind==="incident"&&i.event.eventType==="GOAL"&&i.event.minute===90));
 assert(has(groups[0],"2136824785992626611"),"full-time update first");
 assert.deepEqual(groups.slice(1,4).map(g=>g.minute),[94,93,92],"94', 90+3', 92' in match-minute order");
 assert(has(groups[2],"2136822481230975014"),"90+3 save is its own card");
 assert(has(goal,"2136821867562340561"),"90+1 club goal matches official 90' scorer");
 assert(!has(goal,"2136821116995870768"),"stoppage announcement must not be joined to goal");
 assert(groups.indexOf(goal)<groups.findIndex(g=>has(g,"2136821116995870768")),"goal ahead of added-time announcement");
 const red=groups.find(g=>g.items.some(i=>i.kind==="incident"&&i.event.minute===86));
 assert(has(red,"2136820474499809338"),"second yellow pairs with matching red-card X post");
 assert.equal(classify({eventType:"SECOND_YELLOW_CARD"}),"red");
 assert.equal(groups.filter(g=>has(g,"2136807378544652605")||has(g,"2136807131592433956")).length,1,"reissued half-time posts collapse");
 assert(groups.findIndex(g=>g.items.some(i=>i.kind==="incident"&&i.event.minute===80))<groups.findIndex(g=>has(g,"2136815886128255446")),"red card ahead of old GIF");
 const before=JSON.parse(JSON.stringify(fixture));before.matchday.featured.events=before.matchday.featured.events.filter(e=>e.createdAt<="2026-12-26T13:39:30Z");before.x.posts=before.x.posts.filter(p=>p.createdAt<="2026-12-26T13:39:30Z");assert.equal(fn(before).groups[0].minute,80,"in-play red card first even before club post");
 const pending=JSON.parse(JSON.stringify(before));pending.x.posts.unshift({id:"new-media-test",text:"New media-only test",createdAt:"2026-12-26T13:39:31Z"});assert(has(fn(pending).groups[0],"new-media-test"),"new unnumbered post can move to top");
 console.log(filename+": match chronology regression passed");
}
