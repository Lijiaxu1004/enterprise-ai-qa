import React, { useEffect, useState } from "react";

interface Product {
  id: number;
  title: string;
  price: number;
}

interface Address {
  id: number;
  recipient: string;
  phone: string;
  full_address: string;
  is_default: boolean;
}

export function App() {
  const isMobile = window.location.pathname.startsWith("/m");
  const [token] = useState<string>("tok_buyer_default");
  const [products, setProducts] = useState<Product[]>([]);
  const [addresses, setAddresses] = useState<Address[]>([]);
  const [cart, setCart] = useState<Array<{ product: Product; quantity: number }>>([]);
  const [couponCode, setCouponCode] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selectedAddrId, setSelectedAddrId] = useState<number | null>(null);
  const [riskModalOpen, setRiskModalOpen] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [message, setMessage] = useState("");
  const [uploadStatus, setUploadStatus] = useState("");

  useEffect(() => {
    fetch("/api/products")
      .then((r) => r.json())
      .then((list: Product[]) => {
        setProducts(list);
        if (list[0]) setCart([{ product: list[0], quantity: 1 }]);
      });
    refreshAddresses();
    fetch("/api/telemetry/events", { method: "POST" });
  }, []);

  const refreshAddresses = () => {
    fetch("/api/addresses", {
      headers: { Authorization: `Bearer ${token}` }
    })
      .then((r) => r.json())
      .then((rows: Address[]) => {
        setAddresses(rows);
        const def = rows.find((a) => a.is_default);
        if (def) setSelectedAddrId(def.id);
      });
  };

  const totalAmount = cart.reduce((s, i) => s + i.product.price * i.quantity, 0);
  const currentDefaultAddress = addresses.find((a) => a.is_default);

  const executeOrderSubmit = async () => {
    const resp = await fetch("/api/orders", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        items: cart.map((c) => ({ productId: c.product.id, quantity: c.quantity })),
        ...(couponCode ? { couponCode } : {})
      })
    });
    const data = await resp.json();
    if (resp.ok) {
      setMessage(`下单成功，单号 #${String(data.orderId)}`);
    } else {
      setMessage(String(data.error ?? "下单失败"));
    }
  };

  const handleCheckoutClick = () => {
    if (totalAmount > 5000) {
      setRiskModalOpen(true);
      setCooldown(3);
      const timer = setInterval(() => {
        setCooldown((prev) => {
          if (prev <= 1) {
            clearInterval(timer);
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
      return;
    }
    void executeOrderSubmit();
  };

  const handleConfirmAddress = async () => {
    if (selectedAddrId === null) return;
    await fetch(`/api/addresses/${selectedAddrId}/default`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}` }
    });
    refreshAddresses();
    setDrawerOpen(false);
  };

  const handleUploadProof = async () => {
    const resp = await fetch("/api/after-sales/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` }
    });
    if (resp.ok) {
      setUploadStatus("凭证上传完成");
    }
  };

  return (
    <div style={{ maxWidth: isMobile ? 390 : 960, margin: "0 auto", padding: 16, paddingBottom: 96 }}>
      <h2>{isMobile ? "优选商城 H5" : "优选商城 PC"}</h2>

      <section style={{ background: "#fff", padding: 12, borderRadius: 8, marginBottom: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div>
            <strong>默认收货地址：</strong>
            <span>{currentDefaultAddress?.full_address ?? "加载中..."}</span>
          </div>
          <button onClick={() => setDrawerOpen(true)}>切换地址</button>
        </div>
      </section>

      <section style={{ background: "#fff", padding: 12, borderRadius: 8, marginBottom: 12 }}>
        <h3>在售商品</h3>
        {products.map((p) => (
          <div key={p.id} style={{ display: "flex", justifyContent: "space-between", padding: "6px 0" }}>
            <span>
              {p.title} — ¥{p.price}
            </span>
            <button
              onClick={() =>
                setCart((prev) => [...prev, { product: p, quantity: 1 }])
              }
            >
              加入购物车
            </button>
          </div>
        ))}
      </section>

      <section style={{ background: "#fff", padding: 12, borderRadius: 8, marginBottom: 12 }}>
        <h3>结算清单</h3>
        {cart.map((item, idx) => (
          <div
            key={`${item.product.id}-${idx}`}
            style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}
          >
            <span>
              {item.product.title} × {item.quantity}
            </span>
            <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
              <button
                onClick={() =>
                  setCart((prev) =>
                    prev.map((c, i) => (i === idx ? { ...c, quantity: c.quantity + 1 } : c))
                  )
                }
              >
                +
              </button>
              <button
                aria-label="删除商品"
                style={
                  isMobile
                    ? { width: 18, height: 18, padding: 0, fontSize: 10, lineHeight: "16px" }
                    : { padding: "4px 8px" }
                }
                onClick={() => setCart((prev) => prev.filter((_, i) => i !== idx))}
              >
                ×
              </button>
            </div>
          </div>
        ))}

        <div style={{ marginTop: 8 }}>
          <input
            placeholder="输入优惠券码（如 SAVE20 / FULL100）"
            value={couponCode}
            onChange={(e) => setCouponCode(e.target.value)}
          />
        </div>

        <div style={{ marginTop: 12, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <strong>合计：¥{totalAmount.toFixed(2)}</strong>
          <button
            onClick={handleCheckoutClick}
            style={{ background: "#e53935", color: "#fff", border: "none", padding: "10px 20px", borderRadius: 6 }}
          >
            立即下单
          </button>
        </div>
        {message && <p role="status">{message}</p>}
      </section>

      <section style={{ background: "#fff", padding: 12, borderRadius: 8 }}>
        <h3>售后与账户服务</h3>
        <button onClick={handleUploadProof}>上传售后凭证图片</button>
        {uploadStatus && <span> {uploadStatus}</span>}
      </section>

      {drawerOpen && (
        <div
          style={{
            position: "fixed",
            left: 0,
            right: 0,
            bottom: 0,
            background: "#fff",
            borderTop: "1px solid #ddd",
            padding: 16,
            zIndex: 100
          }}
        >
          <h4>选择默认收货地址</h4>
          {addresses.map((a) => (
            <label key={a.id} style={{ display: "block", marginBottom: 8 }}>
              <input
                type="radio"
                name="addr"
                checked={selectedAddrId === a.id}
                onChange={() => setSelectedAddrId(a.id)}
              />
              {a.full_address}
            </label>
          ))}
          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 12 }}>
            <button onClick={handleConfirmAddress}>确认收货地址</button>
          </div>
        </div>
      )}

      {isMobile && (
        <div
          aria-label="在线客服悬浮窗"
          style={{
            position: "fixed",
            right: 12,
            bottom: 10,
            width: 88,
            height: 56,
            background: "#1976d2",
            color: "#fff",
            borderRadius: 28,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 9999
          }}
        >
          在线客服
        </div>
      )}

      {riskModalOpen && (
        <div
          role="dialog"
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.45)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 10000
          }}
        >
          <div style={{ background: "#fff", padding: 20, borderRadius: 8, maxWidth: 320 }}>
            <h4>大额交易风险确认</h4>
            <p>当前订单金额超过 5000 元，请核实收款方与商品信息谨防电信诈骗。</p>
            <button
              disabled={cooldown > 0}
              onClick={() => {
                setRiskModalOpen(false);
                void executeOrderSubmit();
              }}
            >
              {cooldown > 0 ? `请仔细阅读 (${cooldown}s)` : "确认已知晓风险并支付"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
