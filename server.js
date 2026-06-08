import express from 'express';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'store.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const UPLOADS_DIR = path.join(PUBLIC_DIR, 'uploads');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(express.static(PUBLIC_DIR));

const storage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, UPLOADS_DIR),
  filename: (_, file, cb) => {
    const clean = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '-');
    cb(null, `${Date.now()}-${clean}`);
  }
});
const upload = multer({ storage });

function readDb() {
  return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
}
function writeDb(data) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2), 'utf8');
}
function normalizeWhatsApp(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '966560661478';
  if (digits.startsWith('966')) return digits;
  if (digits.startsWith('0')) return `966${digits.slice(1)}`;
  return digits;
}
function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
function buildWhatsAppText(order, db) {
  const currency = db.settings.currency || 'ر.س';
  return `السلام عليكم، هذا طلب جديد من موقع ${db.settings.storeName}\n\nاسم العميل: ${order.customer.name}\nرقم الجوال: ${order.customer.phone}\nالمدينة: ${order.customer.city}\nالحي: ${order.customer.area || '-'}\n\nالطلبات:\n${order.items.map(i => `- ${i.nameAr} × ${i.qty} = ${i.lineTotal} ${currency}`).join('\n')}\n\nإجمالي الطلب: ${order.total} ${currency}\nطريقة الدفع: الدفع عند الاستلام\nملاحظات: ${order.customer.notes || '-'}\n`;
}

app.get('/api/health', (_, res) => res.json({ ok: true }));

app.get('/api/public-settings', (_, res) => {
  const db = readDb();
  res.json(db.settings);
});

app.post('/api/admin/login', (req, res) => {
  const { username, password } = req.body;
  const db = readDb();
  const ok = username === db.admin.username && password === db.admin.password;
  res.status(ok ? 200 : 401).json({ success: ok, message: ok ? 'ok' : 'invalid credentials' });
});

app.get('/api/categories', (_, res) => {
  const db = readDb();
  res.json(db.categories);
});

app.get('/api/products', (req, res) => {
  const db = readDb();
  const includeAll = req.query.admin === '1';
  const products = includeAll ? db.products : db.products.filter(p => p.available !== false);
  res.json(products);
});

app.post('/api/products', (req, res) => {
  const db = readDb();
  const body = req.body;
  const product = {
    id: Date.now(),
    category: body.category,
    nameAr: body.nameAr,
    nameEn: body.nameEn,
    price: Number(body.price || 0),
    image: body.image || '',
    emoji: body.emoji || '🛍️',
    available: body.available !== false,
    descriptionAr: body.descriptionAr || '',
    descriptionEn: body.descriptionEn || ''
  };
  db.products.unshift(product);
  writeDb(db);
  res.status(201).json(product);
});

app.put('/api/products/:id', (req, res) => {
  const db = readDb();
  const id = Number(req.params.id);
  const index = db.products.findIndex(p => p.id === id);
  if (index === -1) return res.status(404).json({ message: 'Product not found' });
  db.products[index] = { ...db.products[index], ...req.body, id, price: Number(req.body.price ?? db.products[index].price) };
  writeDb(db);
  res.json(db.products[index]);
});

app.delete('/api/products/:id', (req, res) => {
  const db = readDb();
  const id = Number(req.params.id);
  db.products = db.products.filter(p => p.id !== id);
  writeDb(db);
  res.json({ success: true });
});

app.post('/api/upload', upload.single('image'), (req, res) => {
  const db = readDb();
  const item = {
    id: Date.now(),
    fileName: req.file.filename,
    url: `/uploads/${req.file.filename}`,
    uploadedAt: new Date().toISOString()
  };
  db.media.unshift(item);
  writeDb(db);
  res.status(201).json(item);
});

app.get('/api/media', (_, res) => {
  const db = readDb();
  res.json(db.media);
});

app.get('/api/orders', (_, res) => {
  const db = readDb();
  res.json(db.orders.slice().reverse());
});

app.post('/api/orders', (req, res) => {
  const db = readDb();
  const { customer, items, customerLat, customerLng } = req.body;
  if (!customer?.name || !customer?.phone || !customer?.city || !Array.isArray(items) || !items.length) {
    return res.status(400).json({ message: 'Missing required order data' });
  }
  const detailedItems = items.map(item => {
    const product = db.products.find(p => p.id === Number(item.id) && p.available !== false);
    if (!product) return null;
    const qty = Math.max(1, Number(item.qty || 1));
    return {
      id: product.id,
      nameAr: product.nameAr,
      nameEn: product.nameEn,
      qty,
      price: Number(product.price),
      lineTotal: Number(product.price) * qty
    };
  }).filter(Boolean);
  if (!detailedItems.length) return res.status(400).json({ message: 'No valid items found' });
  const lat = Number(customerLat);
  const lng = Number(customerLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return res.status(400).json({ message: 'Customer coordinates are required' });
  }
  const distanceKm = haversineKm(db.settings.storeLat, db.settings.storeLng, lat, lng);
  if (distanceKm > db.settings.deliveryRadiusKm) {
    return res.status(400).json({ message: 'خارج نطاق التوصيل', distanceKm });
  }
  const subtotal = detailedItems.reduce((sum, item) => sum + item.lineTotal, 0);
  const total = subtotal + Number(db.settings.deliveryFee || 0);
  const order = {
    id: Date.now(),
    createdAt: new Date().toISOString(),
    status: 'جديد',
    customer: {
      name: customer.name,
      phone: customer.phone,
      city: customer.city,
      area: customer.area || '',
      notes: customer.notes || ''
    },
    customerLat: lat,
    customerLng: lng,
    distanceKm: Number(distanceKm.toFixed(2)),
    items: detailedItems,
    subtotal,
    deliveryFee: Number(db.settings.deliveryFee || 0),
    total
  };
  db.orders.push(order);
  writeDb(db);
  const whatsappText = buildWhatsAppText(order, db);
  const whatsappUrl = `https://wa.me/${normalizeWhatsApp(db.settings.whatsapp)}?text=${encodeURIComponent(whatsappText)}`;
  res.status(201).json({ success: true, order, whatsappText, whatsappUrl });
});

app.patch('/api/orders/:id/status', (req, res) => {
  const db = readDb();
  const id = Number(req.params.id);
  const order = db.orders.find(o => o.id === id);
  if (!order) return res.status(404).json({ message: 'Order not found' });
  order.status = req.body.status || order.status;
  writeDb(db);
  res.json(order);
});

app.get('/api/dashboard', (_, res) => {
  const db = readDb();
  const availableProducts = db.products.filter(p => p.available !== false).length;
  const totalSales = db.orders.reduce((sum, o) => sum + Number(o.total || 0), 0);
  res.json({
    products: db.products.length,
    availableProducts,
    orders: db.orders.length,
    media: db.media.length,
    totalSales,
    radiusKm: db.settings.deliveryRadiusKm
  });
});

app.put('/api/settings', (req, res) => {
  const db = readDb();
  db.settings = {
    ...db.settings,
    ...req.body,
    storeLat: Number(req.body.storeLat ?? db.settings.storeLat),
    storeLng: Number(req.body.storeLng ?? db.settings.storeLng),
    deliveryRadiusKm: Number(req.body.deliveryRadiusKm ?? db.settings.deliveryRadiusKm),
    deliveryFee: Number(req.body.deliveryFee ?? db.settings.deliveryFee)
  };
  writeDb(db);
  res.json(db.settings);
});

app.get('*', (req, res) => {
  if (req.path === '/admin') return res.sendFile(path.join(PUBLIC_DIR, 'admin.html'));
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Abu Khalid market running on http://localhost:${PORT}`);
});