# TeslaPlay

YouTube ด้วยบัญชีของคุณเอง สำหรับเบราว์เซอร์ในรถ (และมือถือ/แท็บเล็ต) ที่รันบนเซิร์ฟเวอร์ที่บ้านด้วย Docker
ไม่ต้องล็อกอิน Google ผ่านบริการของคนอื่น: token เก็บแบบเข้ารหัสในเครื่องคุณเท่านั้น

![หน้าแรก](docs/home.png)

## ทำอะไรได้บ้าง

- **ล็อกอิน Google ด้วยมือถือ**: จอรถแสดง QR + รหัส สแกนแล้วกดอนุญาต (ขอสิทธิ์แค่อ่าน `youtube.readonly`)
- **หน้าแรก**: คลิปล่าสุดจากช่องที่ติดตาม + ไลฟ์ที่กำลังออกอากาศ
- ช่องที่ติดตาม, หน้าช่อง, เพลย์ลิสต์ของคุณ, วิดีโอที่ชอบ, ค้นหา
- เล่นผ่าน **YouTube player ทางการ** (IFrame API) และเล่นคลิปถัดไปอัตโนมัติ
- **เสียงอย่างเดียวขณะรถวิ่ง**: ใช้ความเร็วจาก GPS ของเบราว์เซอร์ วิ่งเกิน ~5 กม./ชม. 3 วินาที จะเปลี่ยนเป็นเสียงอย่างเดียว (ไม่มีภาพบนจอ) จอดนิ่ง 5 วินาทีจะกลับเป็นวิดีโอต่อจากจุดเดิม มีปุ่ม 📺/🎧 สลับเองได้
- รหัสผ่านเข้าแอป, คุกกี้ 90 วัน, จำกัดการเดารหัส

| เชื่อมต่อ Google | เสียงอย่างเดียว |
|---|---|
| ![connect](docs/connect.png) | ![audio](docs/audio.png) |

### ข้อจำกัดที่ควรรู้

- แอปนี้ **ไม่ได้** หลบระบบของ Tesla ที่หยุดวิดีโอขณะรถวิ่ง วิดีโอบนจอกลางดูได้เมื่อรถจอด ผู้โดยสารดูวิดีโอเต็มได้บนมือถือ/แท็บเล็ตของตัวเองผ่าน URL เดียวกัน
- โหมดเสียงอย่างเดียวใช้ **yt-dlp** ดึงสตรีมเสียง ซึ่ง **ขัดกับข้อตกลงการใช้งานของ YouTube** (ใช้ส่วนตัว) และต้องอัปเดตบ่อยตาม YouTube (container อัปเดต yt-dlp เองทุกครั้งที่เริ่ม) ถ้าไม่ต้องการ ตั้ง `AUDIO_MODE=false` แล้ววิดีโอจะหยุดรอระหว่างรถวิ่งแทน
- ยังไม่รู้ว่าเบราว์เซอร์ Tesla ยอมเล่นเสียงขณะเข้าเกียร์ D หรือไม่ ถ้าไม่ยอม โหมดนี้จะใช้ได้บนมือถือ/แท็บเล็ตเท่านั้น
- ไลฟ์สดฟังแบบเสียงอย่างเดียวไม่ได้
- YouTube API ไม่ให้เข้าถึง “ดูภายหลัง” และประวัติการดู
- โฆษณาอาจขึ้นในตัวเล่น (เหมือน embed ทั่วไป)
- โควตา YouTube API ฟรี 10,000 หน่วย/วัน: รายการทั่วไป 1 หน่วย, **ค้นหา 100 หน่วย** หน้าแรกใช้ RSS ของ YouTube (ไม่เสียโควตา) และ cache ไว้ 20 นาที

## ติดตั้ง

ต้องมี: เครื่องที่รัน Docker (x86_64 หรือ ARM64 เช่น Raspberry Pi 4/5), โดเมนที่อยู่ใน Cloudflare

### 1. สร้าง Google OAuth client (ฟรี)

1. เข้า <https://console.cloud.google.com/> → สร้างโปรเจกต์ใหม่
2. **APIs & Services → Library** → เปิด **YouTube Data API v3**
3. **APIs & Services → OAuth consent screen** (Google Auth Platform)
   - User type: **External**, ใส่ชื่อแอปและอีเมล
   - **Audience → Test users**: เพิ่มอีเมล Google ของคุณ (ไม่ต้องส่งให้ Google รีวิว)
   - หมายเหตุ: ถ้าแอปอยู่สถานะ *Testing* token จะหมดอายุทุก 7 วัน ต้องสแกนเชื่อมต่อใหม่ ถ้าไม่อยากให้หมดอายุ กด **Publish app** (สำหรับใช้คนเดียวไม่ต้องผ่านรีวิว แต่จะเห็นคำเตือน “Google hasn't verified this app” ตอนอนุญาต กด Continue ได้)
4. **Credentials → Create credentials → OAuth client ID**
   - Application type: **TVs and Limited Input devices**
   - คัดลอก **Client ID** และ **Client secret**

### 2. สร้าง Cloudflare Tunnel

1. Cloudflare dashboard → **Zero Trust → Networks → Tunnels → Create a tunnel** → เลือก **Cloudflared**
2. ตั้งชื่อ แล้วคัดลอก **token** (ส่วนหลัง `--token` ในคำสั่งติดตั้ง)
3. **Public hostname**: เช่น `play.yourdomain.com` → Service: `HTTP` `teslaplay:8080`

### 3. รัน

```bash
git clone https://github.com/mrkaqz/teslaplay.git
```

```bash
cd teslaplay && cp .env.example .env
```

แก้ `.env`: ใส่ `APP_PASSWORD`, `APP_SECRET` (สร้างด้วย `openssl rand -base64 48`), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `TUNNEL_TOKEN`

```bash
docker compose up -d --build
```

### 4. ใช้ในรถ

1. เปิดเบราว์เซอร์ในรถไปที่ `https://play.yourdomain.com` → ใส่รหัสผ่าน
2. กด **เริ่มเชื่อมต่อ** → สแกน QR ด้วยมือถือ → ใส่รหัส → อนุญาต
3. บันทึกหน้าเป็น Favorite ในเบราว์เซอร์รถ
4. เมื่อเข้าหน้าเล่น เบราว์เซอร์จะขอสิทธิ์ตำแหน่ง (ใช้ดูความเร็วเพื่อสลับโหมดเสียง) กดอนุญาต

### เช็กลิสต์ทดสอบครั้งแรก

- [ ] จอดรถ: หน้าแรกขึ้นคลิปจากช่องที่ติดตาม, กดเล่นได้, จบแล้วเล่นคลิปถัดไป
- [ ] กด 🎧 ตอนจอด: เสียงเล่นต่อจากจุดเดิม (ถ้าขึ้น “เล่นเสียงไม่ได้” ดู `docker compose logs teslaplay`)
- [ ] ขับรถ: ภายในไม่กี่วินาทีสลับเป็นเสียงอย่างเดียว / จอดแล้วกลับเป็นวิดีโอ
- [ ] มือถือผู้โดยสาร: เปิด URL เดียวกันได้

## อัปเดต

```bash
git pull && docker compose up -d --build
```

## ความปลอดภัยและข้อมูล

- refresh token ของ Google เข้ารหัส AES-256-GCM ด้วย `APP_SECRET` เก็บใน volume `teslaplay-data` (SQLite)
- access token อยู่บนเซิร์ฟเวอร์เท่านั้น เบราว์เซอร์ไม่เคยเห็น
- ตั้งค่า → **ยกเลิกการเชื่อมต่อ Google** จะเพิกถอน token ที่ Google และลบออกจากเครื่อง
- พอร์ตแอปไม่ได้เปิดออกนอก Docker; เข้าได้ผ่าน Cloudflare Tunnel เท่านั้น (เพิ่ม Cloudflare Access ซ้อนได้ ถ้าเบราว์เซอร์รถล็อกอินได้)

## พัฒนา

```bash
npm install && npm test
```

```bash
APP_PASSWORD=dev APP_SECRET=$(openssl rand -base64 48) COOKIE_SECURE=false DATA_DIR=./data npm run dev
```

```bash
npm run dev:web
```

โครงสร้าง: `server/` (Fastify + `node:sqlite`), `web/` (Vite + Preact), `test/` (vitest)

ไม่เกี่ยวข้องกับ Tesla, YouTube หรือ Google
