# main.py - GoldTrader OKX Bot
import threading, time, traceback
import ccxt
from kivy.app import App
from kivy.uix.boxlayout import BoxLayout
from kivy.uix.label import Label
from kivy.uix.textinput import TextInput
from kivy.uix.button import Button
from kivy.uix.spinner import Spinner
from kivy.uix.slider import Slider
from kivy.uix.scrollview import ScrollView
from kivy.clock import Clock

SYMBOL = 'PAXG/USDT:USDT'  # طلای OKX (فیوچرز)

def ema_list(values, period):
    k = 2 / (period + 1)
    ema_vals = [values[0]]
    for v in values[1:]:
        ema_vals.append(v * k + ema_vals[-1] * (1-k))
    return ema_vals

def rsi_calc(closes, period=14):
    gains, losses = [], []
    for i in range(1, len(closes)):
        d = closes[i] - closes[i-1]
        gains.append(max(d, 0))
        losses.append(max(-d, 0))
    if len(gains) < period: return 50
    ag = sum(gains[-period:]) / period
    al = sum(losses[-period:]) / period
    if al == 0: return 100
    rs = ag / al
    return 100 - (100 / (1 + rs))

# *** اینجا منطق سیگنال توئه ***
# فعلا من یه استراتژی پیش‌فرض گذاشتم (کراس EMA9/21)
# بعدا بگو استراتژی خودت چیه تا این تابع رو عوض کنم
def get_signal(closes):
    if len(closes) < 30: return None
    e9 = ema_list(closes, 9)
    e21 = ema_list(closes, 21)
    r = rsi_calc(closes)
    # کراس به بالا = BUY
    if e9[-1] > e21[-1] and e9[-2] <= e21[-2] and r < 70:
        return 'BUY'
    # کراس به پایین = SELL
    if e9[-1] < e21[-1] and e9[-2] >= e21[-2] and r > 30:
        return 'SELL'
    return None

class TraderUI(BoxLayout):
    def __init__(self, **kwargs):
        super().__init__(orientation='vertical', padding=10, spacing=8, **kwargs)
        self.running = False

        self.add_widget(Label(text='🤖 GoldTrader - OKX Bot', font_size=22, size_hint_y=None, height=40))

        self.api_key = TextInput(hint_text='OKX API Key', size_hint_y=None, height=40)
        self.secret = TextInput(hint_text='OKX Secret', password=True, size_hint_y=None, height=40)
        self.passph = TextInput(hint_text='OKX Passphrase', password=True, size_hint_y=None, height=40)
        self.add_widget(self.api_key); self.add_widget(self.secret); self.add_widget(self.passph)

        self.tf = Spinner(text='15m', values=['1m','5m','15m','1H','4H'], size_hint_y=None, height=40)
        self.add_widget(Label(text='تایم فریم:', size_hint_y=None, height=20))
        self.add_widget(self.tf)

        self.lev_label = Label(text='ضریب (لوریج): 10x', size_hint_y=None, height=20)
        self.lev = Slider(min=1, max=20, value=10, step=1, size_hint_y=None, height=40)
        self.lev.bind(value=lambda a,v: setattr(self.lev_label, 'text', f'ضریب (لوریج): {int(v)}x'))
        self.add_widget(self.lev_label); self.add_widget(self.lev)

        self.amount = TextInput(text='20', hint_text='مبلغ هر معامله به دلار', input_filter='float', size_hint_y=None, height=40)
        self.add_widget(Label(text='مبلغ هر معامله ($):', size_hint_y=None, height=20))
        self.add_widget(self.amount)

        btns = BoxLayout(size_hint_y=None, height=50, spacing=10)
        self.start_btn = Button(text='START', background_color=(0,0.7,0,1))
        self.stop_btn = Button(text='STOP', background_color=(0.8,0,0,1))
        self.start_btn.bind(on_press=self.start_bot)
        self.stop_btn.bind(on_press=self.stop_bot)
        btns.add_widget(self.start_btn); btns.add_widget(self.stop_btn)
        self.add_widget(btns)

        self.log_label = Label(text='آماده...', size_hint_y=None, markup=True)
        self.log_label.bind(texture_size=lambda a,v: setattr(self.log_label, 'height', v[1]))
        scroll = ScrollView()
        scroll.add_widget(self.log_label)
        self.add_widget(scroll)

    def log(self, txt):
        def _update(dt):
            self.log_label.text += '\n' + txt
        Clock.schedule_once(_update)

    def start_bot(self, x):
        if self.running: return
        self.running = True
        self.log('✅ ربات روشن شد...')
        threading.Thread(target=self.bot_loop, daemon=True).start()

    def stop_bot(self, x):
        self.running = False
        self.log('⛔ ربات خاموش شد.')

    def bot_loop(self):
        try:
            ex = ccxt.okx({
                'apiKey': self.api_key.text.strip(),
                'secret': self.secret.text.strip(),
                'password': self.passph.text.strip(),
            })
            # حالت دمو برای تست - برای واقعی کردن این ۲ خط رو پاک کن
            ex.headers = {'x-simulated-trading': '1'}
            
            symbol = SYMBOL
            tf = self.tf.text
            lev = int(self.lev.value)
            usdt = float(self.amount.text)

            ex.set_leverage(lev, symbol)
            self.log(f'وصل شد به OKX | {symbol} | TF:{tf} | x{lev} | ${usdt}')

            last_side = None
            while self.running:
                try:
                    candles = ex.fetch_ohlcv(symbol, tf, limit=100)
                    closes = [c[4] for c in candles]
                    price = closes[-1]
                    sig = get_signal(closes)
                    self.log(f'قیمت: {price} | بررسی...')

                    if sig and sig != last_side:
                        self.log(f'📢 سیگنال: {sig}')
                        # محاسبه حجم: مبلغ * لوریج / قیمت
                        vol = round((usdt * lev) / price, 3)
                        side = 'buy' if sig == 'BUY' else 'sell'
                        order = ex.create_market_order(symbol, side, vol)
                        self.log(f'✅ پوزیشن {sig} باز شد حجم:{vol}')
                        last_side = sig
                    time.sleep(30)
                except Exception as e:
                    self.log(f'خطا: {e}')
                    time.sleep(10)
        except Exception as e:
            self.log(f'خطای اتصال: {e}\n{traceback.format_exc()}')
            self.running = False

class GoldApp(App):
    def build(self):
        return TraderUI()

if __name__ == '__main__':
    GoldApp().run()
