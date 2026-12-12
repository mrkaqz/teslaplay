# TeslaPlay

YouTube ด้วยบัญชีของคุณเอง สำหรับเบราว์เซอร์ในรถ (และมือถือ/แท็บเล็ต) ที่รันบนเซิร์ฟเวอร์ที่บ้านด้วย Docker
ไม่ต้องล็อกอิน Google ผ่านบริการของคนอื่น: token เก็บแบบเข้ารหัสในเครื่องคุณเท่านั้น

![หน้าแรก](docs/home.png)

## ทำอะไรได้บ้าง

- **ล็อกอิน Google ด้วยมือถือ**: จอรถแสดง QR + รหัส สแกนแล้วกดอนุญาต (ขอสิทธิ์แค่อ่าน `youtube.readonly`)
- **หลายคนขับ**: แต่ละคนเชื่อมบัญชี YouTube ของตัวเอง เปิดแอปแล้วเลือกว่า “ใครกำลังขับ?” เห็นช่องที่ติดตาม เพลย์ลิสต์ และวิดีโอที่ชอบของตัวเอง เปลี่ยนคนได้จากชื่อมุมบน
- **หน้าแรก**: คลิปล่าสุดจากช่องที่ติดตาม + ไลฟ์ที่กำลังออกอากาศ
- ช่องที่ติดตาม, หน้าช่อง, เพลย์ลิสต์ของคุณ, วิดีโอที่ชอบ, ค้นหา
- เล่นวิดีโอ VOD ผ่าน **`<canvas>` + WebCodecs (`VideoDecoder` / `AudioDecoder`) + Web Audio** โดยไม่ใช้แท็ก `<video>` (รองรับสูงสุด 720p H.264/Opus) และสลับเป็นตัวเล่น YouTube อัตโนมัติสำหรับไลฟ์สดหรือเบราว์เซอร์ที่ไม่รองรับ WebCodecs
- **เล่นต่อเนื่องตลอดเวลา**: ไม่หยุดหรือสลับโหมดอัตโนมัติตาม GPS ขณะรถวิ่ง และยังมีปุ่ม 📺/🎧 ให้สลับเป็นโหมดเสียงอย่างเดียวเองได้ทุกเมื่อ
- **เล่นจบแล้วทำอะไร เลือกได้** ที่ **ตั้งค่า → เมื่อเล่นจบ** (แยกแต่ละคนขับ และแยกวิดีโอ/เสียง): เล่นรายการถัดไปต่อ หรือกลับหน้าแรก ค่าเริ่มต้นคือวิดีโอกลับหน้าแรก ส่วนเสียงอย่างเดียวเล่นต่อ จะได้ไม่ต้องแตะจอขณะขับ
- รหัสผ่านเข้าแอป, คุกกี้ 90 วัน, จำกัดการเดารหัส
- **Log อ่านง่าย**: กำลังดาวน์โหลดคลิปไหน ไปกี่ % ใครกำลังเล่นอะไรถึงนาทีไหน และเกิด error อะไร ดูได้ใน log ของ container / add-on และที่ ตั้งค่า → Debug log

| เชื่อมต่อ Google | เสียงอย่างเดียว |
|---|---|
| ![connect](docs/connect.png) | ![audio](docs/audio.png) |

### ข้อจำกัดที่ควรรู้

- โหมดวิดีโอ `<canvas>` และโหมดเสียงอย่างเดียวใช้ **yt-dlp** (+ **ffmpeg** ในการ remux stream โดยไม่แปลงภาพใหม่) ซึ่ง **ขัดกับข้อตกลงการใช้งานของ YouTube** (ใช้ส่วนตัว) และต้องอัปเดตบ่อยตาม YouTube (container อัปเดต yt-dlp เองทุกครั้งที่เริ่ม เว้นแต่ปิดทั้ง `VIDEO_STREAM` และ `AUDIO_MODE` หรือตั้ง `YTDLP_AUTO_UPDATE=false`) หากต้องการใช้เฉพาะ YouTube IFrame สามารถตั้ง `VIDEO_STREAM=false` และ `AUDIO_MODE=false`
- โหมด canvas และโหมดเสียงอย่างเดียวจะดาวน์โหลดทั้งไฟล์ลงเซิร์ฟเวอร์ก่อนแล้วจึงเล่น (มีสถานะความคืบหน้า โหมดเสียงจะโหลดไฟล์ลงเบราว์เซอร์ต่ออีกขั้นเพื่อไม่ให้สะดุดเมื่อสัญญาณอ่อน) ไฟล์เก็บใน `/data/videos` ไม่เกิน `VIDEO_CACHE_MB` (ค่าเริ่มต้น 5000 MB) เกินแล้วลบไฟล์เก่าสุด
- การกรอเวลาในโหมด canvas จะเริ่มจากเฟรมหลัก (keyframe) ก่อนจุดที่เลือก จึงอาจย้อนไปก่อนจุดนั้นสองสามวินาที
- ไลฟ์สดเล่นผ่าน YouTube IFrame และฟังแบบเสียงอย่างเดียวไม่ได้
- YouTube API ไม่ให้เข้าถึง “ดูภายหลัง” และประวัติการดู
- โฆษณาอาจขึ้นในตัวเล่น (เหมือน embed ทั่วไป)
- โปรไฟล์คนขับไม่มี PIN: ใครที่รู้รหัสผ่านแอปจะเปิดโปรไฟล์ไหนก็ได้
- โควตา YouTube API ฟรี 10,000 หน่วย/วัน (ใช้ร่วมกันทุกคนขับ): รายการทั่วไป 1 หน่วย, **ค้นหา 100 หน่วย** หน้าแรกใช้ RSS ของ YouTube (ไม่เสียโควตา) และ cache ไว้ 20 นาที

## ติดตั้ง

ต้องมี: เครื่องที่รัน Docker (x86_64 หรือ ARM64 เช่น Raspberry Pi 4/5), โดเมนที่อยู่ใน Cloudflare

### 1. สร้าง Google OAuth client (ฟรี)

1. เข้า <https://console.cloud.google.com/> → สร้างโปรเจกต์ใหม่
2. **APIs & Services → Library** → เปิด **YouTube Data API v3**
3. **APIs & Services → OAuth consent screen** (Google Auth Platform)
   - User type: **External**, ใส่ชื่อแอปและอีเมล
   - **Audience → Test users**: เพิ่มอีเมล Google ของคนขับทุกคนที่จะใช้แอป (ไม่ต้องส่งให้ Google รีวิว)
   - หมายเหตุ: ถ้าแอปอยู่สถานะ *Testing* token จะหมดอายุทุก 7 วัน ต้องสแกนเชื่อมต่อใหม่ ถ้าไม่อยากให้หมดอายุ กด **Publish app** (สำหรับใช้คนเดียวไม่ต้องผ่านรีวิว แต่จะเห็นคำเตือน “Google hasn't verified this app” ตอนอนุญาต กด Continue ได้)
4. **Credentials → Create credentials → OAuth client ID**
   - Application type: **TVs and Limited Input devices**
   - คัดลอก **Client ID** และ **Client secret**

### 2. รัน

ไม่ต้องมีไฟล์ `.env` สร้างไฟล์ `docker-compose.yml`:

```yaml
services:
  teslaplay:
    image: ghcr.io/mrkaqz/teslaplay:latest
    restart: unless-stopped
    environment:
      - PORT=7540
    ports:
      - "7540:7540"
    volumes:
      - teslaplay-data:/data

volumes:
  teslaplay-data:
```

แล้วรัน:

```bash
docker compose pull && docker compose up -d
```

หรือ build เองจากซอร์สโค้ด:

```bash
git clone https://github.com/mrkaqz/teslaplay.git
```

```bash
cd teslaplay && docker compose up -d --build
```

### ติดตั้งเป็น Home Assistant add-on (แทนข้อ 2)

ถ้ามี Home Assistant อยู่แล้ว ไม่ต้องเขียน `docker-compose.yml` เอง

**ต้องมี:** Home Assistant OS หรือ Supervised (x86_64 หรือ ARM64) — แบบ Home Assistant Container / Core ไม่มี add-on ให้ใช้ Docker ตามข้อ 2

#### 1. เพิ่ม repository

กดปุ่มนี้:

[![เพิ่ม repository ใน Home Assistant](https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2Fmrkaqz%2Fteslaplay)

หรือเพิ่มเอง:

1. **Settings → Apps** (เวอร์ชันเก่าชื่อ **Add-ons**) → **Install app** (Add-on Store)
2. เมนู **⋮** มุมขวาบน → **Repositories**
3. วาง `https://github.com/mrkaqz/teslaplay` แล้วกด **Add**

#### 2. ติดตั้งและเริ่ม

1. เลือก **TeslaPlay** ในร้าน (ถ้าไม่เห็น ให้รีเฟรชหน้า หรือเมนู ⋮ → **Check for updates**)
2. กด **Install** (ดาวน์โหลด image อาจใช้เวลาหลายนาที)
3. เปิด **Start on boot** และ **Watchdog** ถ้าต้องการให้ทำงานตลอด
4. กด **Start** แล้วดูแท็บ **Log** ว่าไม่มี error

#### 3. ตั้งค่าครั้งแรก

กด **Open Web UI** (หรือเปิด `http://<IP ของ Home Assistant>:7540`) ตั้งรหัสผ่าน แล้วใส่ Google Client ID / Client secret (ดูข้อ 1 ด้านบน หรือคำแนะนำในหน้าตั้งค่า) จากนั้นเชื่อมต่อบัญชี Google ด้วยการสแกน QR (คนขับคนอื่นกด **เพิ่มคนขับ** ทีหลังได้)

> **สำคัญ:** ตั้งค่าให้เสร็จ **ก่อน** เปิดให้เข้าจากอินเทอร์เน็ต เพราะคนแรกที่เปิดหน้าตั้งค่าจะเป็นคนกำหนดรหัสผ่าน

#### 4. เปิดผ่าน HTTPS (จำเป็นสำหรับตัวเล่น canvas)

ใน Cloudflare Tunnel ของคุณ (dashboard หรือ add-on Cloudflared) เพิ่ม **Public hostname** เช่น `play.yourdomain.com` → Service `HTTP` `<IP ของ Home Assistant>:7540` แล้วใช้ที่อยู่ `https://play.yourdomain.com`

> ถ้าเปิดผ่าน `http://` (รวมถึงปุ่ม Open Web UI) เบราว์เซอร์จะปิด WebCodecs และวิดีโอจะเล่นด้วย **ตัวเล่น YouTube** แทนตัวเล่น canvas เป็นกฎของเบราว์เซอร์ ไม่ใช่ปัญหาของ add-on

#### ตัวเลือกของ add-on (แท็บ Configuration)

| ตัวเลือก | ค่าเริ่มต้น | ความหมาย |
|---|---|---|
| `video_cache_mb` | 2000 | พื้นที่เก็บวิดีโอ/เสียงที่ดาวน์โหลด (MB) เต็มแล้วลบไฟล์เก่าสุด ไม่รวมอยู่ใน backup |
| `reset_password` | off | ลืมรหัสผ่าน: เปิด on → Save → Restart แล้วตั้งรหัสใหม่บนหน้าเว็บ จากนั้นปิดกลับเป็น off |

แก้แล้วต้องกด **Save** และ **Restart** add-on

#### อัปเดตและข้อมูล

- เมื่อมีเวอร์ชันใหม่ Home Assistant จะแสดงปุ่ม **Update** ในหน้า add-on (yt-dlp อัปเดตเองทุกครั้งที่ add-on เริ่มทำงาน จึง restart ได้ถ้าจู่ ๆ เล่นไม่ได้)
- ข้อมูลเก็บถาวรใน add-on และอยู่ใน backup ของ Home Assistant การ **Uninstall** จะลบข้อมูลทั้งหมด
- ถ้าเคยรันด้วย Docker บนเครื่องเดียวกัน ให้หยุด container เดิมก่อน (ใช้พอร์ต 7540 เหมือนกัน) และต้องตั้งค่าใหม่ ข้อมูลไม่ย้ายตามมา

#### แก้ปัญหา

| อาการ | ตรวจสอบ |
|---|---|
| วิดีโอขึ้นเป็นตัวเล่น YouTube | เปิดผ่าน `https://` หรือยัง, ติ๊ก “ตัวเล่นแบบ canvas” ในหน้าตั้งค่า, ไลฟ์สดใช้ตัวเล่น YouTube เสมอ |
| อยากรู้ว่ากำลังดาวน์โหลด/เล่นอะไร | แท็บ **Log** ของ add-on (Docker: `docker compose logs -f`) |
| Start ไม่ได้ | แท็บ **Log** ของ add-on (พอร์ต 7540 อาจถูกใช้อยู่) |
| ขึ้นให้เชื่อมต่อ Google อีกครั้ง | **ตั้งค่า → คนขับ → เชื่อมต่อใหม่** (ถ้า Google app ยังเป็น *Testing* token หมดอายุทุก 7 วัน) |
| เล่นไม่ได้ / เสียงหรือภาพผิดปกติ | ในแอป **ตั้งค่า → Debug log → แสดง log → คัดลอก** |

### 3. ตั้งค่าครั้งแรก

เปิด `http://<IP ของเครื่องที่รัน TeslaPlay>:7540` จากวง LAN แล้วตั้งรหัสผ่าน และใส่ Google Client ID / Client secret ค่าทั้งหมดเก็บถาวรใน volume `teslaplay-data` และแก้ได้ภายหลังในหน้า **ตั้งค่า**

> **สำคัญ:** ตั้งค่าให้เสร็จ **ก่อน** เปิดให้เข้าจากอินเทอร์เน็ต เพราะคนแรกที่เปิดหน้าตั้งค่าจะเป็นคนกำหนดรหัสผ่าน

จากนั้นเพิ่ม **Public hostname** ใน Cloudflare Tunnel ของคุณ (compose นี้ไม่รวม cloudflared): เช่น `play.yourdomain.com` → Service: `HTTP` `<IP ของเครื่อง>:7540`

ลืมรหัสผ่าน: รันคำสั่งนี้แล้วเปิดแอปเพื่อตั้งใหม่

```bash
docker compose exec teslaplay node server/reset.js
```

ยังใช้ไฟล์ `.env` ได้ถ้าต้องการ (ดู [.env.example](.env.example)) โดยเพิ่ม `env_file: .env` ใน service ค่าจาก environment จะมีผลเหนือค่าในหน้าเว็บ

### 4. ใช้ในรถ

1. เปิดเบราว์เซอร์ในรถไปที่ `https://play.yourdomain.com` → ใส่รหัสผ่าน
2. กด **เริ่มเชื่อมต่อ** → สแกน QR ด้วยมือถือ → ใส่รหัส → อนุญาต
3. บันทึกหน้าเป็น Favorite ในเบราว์เซอร์รถ

#### เพิ่มคนขับ

1. เพิ่มอีเมล Google ของคนนั้นใน **Test users** (ข้อ 1) ก่อน
2. ในแอป กด **ตั้งค่า → เพิ่มคนขับ** แล้วให้เจ้าของบัญชีสแกน QR ด้วยมือถือของเขา
3. ชื่อและรูปมาจากบัญชี YouTube เปลี่ยนชื่อหรือลบได้ที่ **ตั้งค่า → คนขับ**

ตั้งแต่ 2 คนขึ้นไป แอปจะถาม “ใครกำลังขับ?” ทุกครั้งที่เปิด แต่ละอุปกรณ์เลือกแยกกันได้

### เช็กลิสต์ทดสอบครั้งแรก

- [ ] เพิ่มคนขับคนที่สอง แล้วสลับไปมา: หน้าแรกและเพลย์ลิสต์เป็นของแต่ละคน
- [ ] เปิดคลิป VOD: ภาพเล่นบน `<canvas>` เสียงออกทาง Web Audio, กรอเวลา/ข้าม/เต็มจอ แล้วภาพกลับมาเร็วและตรงกับเสียง, ดูจบแล้วกลับหน้าแรกหรือเล่นต่อตามที่ตั้งไว้
- [ ] กด 🎧: เสียงเล่นต่อจากจุดเดิม (ถ้าขึ้น “เล่นเสียงไม่ได้” เปิด **ตั้งค่า → Debug log** แล้วกดคัดลอก หรือดู `docker compose logs -f teslaplay`)
- [ ] ขับรถ: วิดีโอและเสียงเล่นต่อเนื่องโดยไม่ถูกสลับหรือหยุดอัตโนมัติ

## อัปเดต

ถ้าใช้ image จาก GitHub:

```bash
docker compose pull && docker compose up -d
```

ถ้า build จากซอร์สโค้ด:

```bash
git pull && docker compose up -d --build
```

ถ้าใช้ Home Assistant add-on: กด **Update** ในหน้า add-on ดูสิ่งที่เปลี่ยนใน [CHANGELOG](teslaplay/CHANGELOG.md)

อัปเดตจากเวอร์ชันก่อนมีโปรไฟล์: การเชื่อมต่อ Google เดิมจะกลายเป็นคนขับคนแรก ไม่ต้องตั้งค่าใหม่

## ความปลอดภัยและข้อมูล

- refresh token ของ Google (ของคนขับแต่ละคน) และ Google client secret เข้ารหัส AES-256-GCM เก็บใน volume `teslaplay-data` (SQLite); รหัสผ่านเก็บเป็น hash (scrypt)
- กุญแจเข้ารหัส (`secret.key`) ถูกสร้างอัตโนมัติใน volume เดียวกัน ใครที่คัดลอก volume ได้จะถอดรหัสได้ หากต้องการแยกกุญแจออก ให้กำหนด `APP_SECRET` เอง
- access token อยู่บนเซิร์ฟเวอร์เท่านั้น เบราว์เซอร์ไม่เคยเห็น
- ตั้งค่า → คนขับ → **ลบ** จะเพิกถอน token ของคนนั้นที่ Google และลบออกจากเครื่อง
- log มีชื่อคนขับและชื่อวิดีโอที่ดู (ตัด URL และ IP ออกแล้ว) ตรวจดูก่อนส่งให้คนอื่น
- พอร์ต 7540 เปิดบนเครื่องโฮสต์ (เครื่องอื่นในวง LAN เข้าถึงได้) อย่าทำ port forward ที่เราเตอร์; ให้เข้าจากภายนอกผ่าน Cloudflare Tunnel เท่านั้น (เพิ่ม Cloudflare Access ซ้อนได้ ถ้าเบราว์เซอร์รถล็อกอินได้)

## พัฒนา

ต้องมี Node.js ≥ 22 (และ `ffmpeg` + `yt-dlp` ใน `PATH` หากทดสอบสตรีมแบบไม่ใช้ Docker)

ออกเวอร์ชันใหม่ของ add-on: เพิ่ม `version` ใน `teslaplay/config.yaml` และเขียน `CHANGELOG.md` แล้ว push ขึ้น `main` CI จะสร้าง image ของเวอร์ชันนั้นให้

```bash
npm install && npm test && npm run build
```

```bash
DATA_DIR=./data npm run dev
```

```bash
npm run dev:web
```

โครงสร้าง: `server/` (Fastify + `node:sqlite`), `web/` (Vite + Preact), `test/` (vitest)

ไม่เกี่ยวข้องกับ Tesla, YouTube หรือ Google
