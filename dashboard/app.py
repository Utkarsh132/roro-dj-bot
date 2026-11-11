"""roroDJ training dashboard (Gradio + Plotly). Reads ./data locally or a HF dataset repo (DASH_DATA_REPO)."""
import json
import os
import time
from pathlib import Path

import gradio as gr
import numpy as np
import pandas as pd
import plotly.graph_objects as go

REPO = os.environ.get("DASH_DATA_REPO")
LOCAL = Path(os.environ.get("DASH_DATA_DIR", Path(__file__).parent / "data"))
COLORS = ["#4cc9f0", "#f72585", "#b8f35c", "#ffb703", "#9d4edd", "#2ec4b6", "#ff7b00"]
ICON = {"pass": "✅", "partial": "⚠️", "fail": "❌", None: "–"}
SCORE = {"pass": 2, "partial": 1, "fail": 0}
LAYOUT = dict(template="plotly_dark", margin=dict(l=45, r=20, t=55, b=45), height=380)


def data_dir() -> Path:
    if REPO:
        try:
            from huggingface_hub import snapshot_download

            return Path(snapshot_download(REPO, repo_type="dataset", token=os.environ.get("HF_TOKEN")))
        except Exception:
            pass
    return LOCAL


def read_json(path: Path, default):
    try:
        return json.loads(Path(path).read_text())
    except Exception:
        return default


def load_runs(d: Path) -> dict[str, pd.DataFrame]:
    runs = {}
    for p in sorted((d / "runs").glob("*/metrics.csv")):
        try:
            df = pd.read_csv(p)
        except Exception:
            continue
        if len(df):
            runs[p.parent.name] = df
    return runs


def train_rows(df: pd.DataFrame) -> pd.DataFrame:
    return df.dropna(subset=["train_loss"]).sort_values("iter")


def val_rows(df: pd.DataFrame) -> pd.DataFrame:
    return df.dropna(subset=["val_loss"]).sort_values("iter")


def ema(s: pd.Series, smooth: float) -> pd.Series:
    return s.ewm(alpha=max(1 - smooth, 0.02)).mean()


def empty_fig(msg: str) -> go.Figure:
    fig = go.Figure()
    fig.add_annotation(text=msg, showarrow=False, font=dict(size=16))
    fig.update_layout(**LAYOUT)
    fig.update_xaxes(visible=False)
    fig.update_yaxes(visible=False)
    return fig


def summary_table(d: Path, runs: dict, sel: list[str]) -> pd.DataFrame:
    rows = []
    for name in sel:
        df = runs[name]
        tr, va = train_rows(df), val_rows(df)
        st = read_json(d / "runs" / name / "status.json", {})
        total, last = st.get("total_iters"), int(df["iter"].max())
        state, eta = st.get("state", "unknown"), "–"
        if "ts" in tr and tr["ts"].notna().sum() > 1:
            span = tr["ts"].max() - tr["ts"].min()
            rate = (tr["iter"].max() - tr[tr["ts"].notna()]["iter"].min()) / span if span > 0 else 0
            if state == "running" and total and rate > 0:
                eta = f"{(total - last) / rate / 60:.1f} min"
            if state == "running" and time.time() - tr["ts"].max() > 180:
                state = "stalled?"
        rows.append({
            "Run": name, "State": state, "Progress": f"{last}/{total}" if total else str(last),
            "Train loss (last)": round(tr["train_loss"].iloc[-1], 3) if len(tr) else None,
            "Train loss (EMA)": round(ema(tr["train_loss"], 0.8).iloc[-1], 3) if len(tr) else None,
            "Val loss (last)": round(va["val_loss"].iloc[-1], 3) if len(va) else None,
            "Best val": round(va["val_loss"].min(), 3) if len(va) else None,
            "Avg tok/s": round(tr["tok_s"].mean()) if len(tr) else None,
            "Tokens": int(tr["tokens"].max()) if len(tr) and tr["tokens"].notna().any() else None,
            "ETA": eta, "Note": st.get("note", ""),
        })
    return pd.DataFrame(rows)


def loss_fig(runs, sel, smooth, xaxis):
    if not sel:
        return empty_fig("No runs yet. Start training with train_logged.sh or load the seed data.")
    fig = go.Figure()
    for i, name in enumerate(sel):
        c, tr, va = COLORS[i % len(COLORS)], train_rows(runs[name]), val_rows(runs[name])
        if not len(tr):
            continue
        x = tr["tokens"] if xaxis == "tokens" else tr["iter"]
        fig.add_trace(go.Scatter(x=x, y=tr["train_loss"], mode="lines", line=dict(color=c, width=1), opacity=0.25,
                                 name=f"{name} raw", legendgroup=name, showlegend=False))
        fig.add_trace(go.Scatter(x=x, y=ema(tr["train_loss"], smooth), mode="lines", line=dict(color=c, width=3),
                                 name=f"{name} train", legendgroup=name))
        if len(va):
            vx = np.interp(va["iter"], tr["iter"], tr["tokens"]) if xaxis == "tokens" and len(tr) > 1 else va["iter"]
            fig.add_trace(go.Scatter(x=vx, y=va["val_loss"], mode="markers+lines", marker=dict(size=10, symbol="diamond", color=c),
                                     line=dict(color=c, dash="dot"), name=f"{name} val", legendgroup=name))
    fig.update_layout(title="Loss (lines: smoothed train, diamonds: validation)", hovermode="x unified",
                      xaxis_title=xaxis, yaxis_title="loss", **LAYOUT)
    return fig


def throughput_fig(runs, sel, smooth):
    fig = go.Figure()
    for i, name in enumerate(sel):
        tr = train_rows(runs[name])
        if len(tr):
            fig.add_trace(go.Scatter(x=tr["iter"], y=ema(tr["tok_s"], smooth), mode="lines",
                                     line=dict(color=COLORS[i % len(COLORS)], width=2), name=name))
    fig.update_layout(title="Throughput (tokens/sec)", xaxis_title="iteration", yaxis_title="tok/s", hovermode="x unified", **LAYOUT)
    return fig if len(fig.data) else empty_fig("No throughput data")


def gap_fig(runs, sel, smooth):
    fig = go.Figure()
    for i, name in enumerate(sel):
        tr, va = train_rows(runs[name]), val_rows(runs[name])
        if len(tr) > 1 and len(va):
            smoothed = ema(tr["train_loss"], smooth)
            gap = va["val_loss"].to_numpy() - np.interp(va["iter"], tr["iter"], smoothed)
            fig.add_trace(go.Bar(x=va["iter"], y=gap, name=name, marker_color=COLORS[i % len(COLORS)]))
    fig.add_hline(y=0, line_color="#888")
    fig.update_layout(title="Validation minus train loss (a large, rising gap suggests overfitting)",
                      xaxis_title="iteration", yaxis_title="gap", barmode="group", **LAYOUT)
    return fig if len(fig.data) else empty_fig("Need both train and validation points")


def refresh(sel, smooth, xaxis):
    d = data_dir()
    runs = load_runs(d)
    sel = [s for s in (sel or list(runs)) if s in runs]
    table = summary_table(d, runs, sel) if sel else pd.DataFrame({"Info": ["No runs found in " + str(d)]})
    stamp = f"Last refresh {time.strftime('%H:%M:%S')} · source: {'HF dataset ' + REPO if REPO else str(d)}"
    return stamp, table, loss_fig(runs, sel, smooth, xaxis), throughput_fig(runs, sel, smooth), gap_fig(runs, sel, smooth)


def scan_runs():
    names = list(load_runs(data_dir()))
    return gr.Dropdown(choices=names, value=names)


def eval_view():
    ev = read_json(data_dir() / "eval.json", {"runs": {}})
    rows = [{"Run": k, **v} for k, v in ev.get("runs", {}).items()]
    df = pd.DataFrame(rows)
    if df.empty:
        return df, empty_fig("No evaluation data"), ev.get("notes", "")
    fig = go.Figure()
    fig.add_trace(go.Bar(x=df["Run"], y=df["base_loss"], name="Base model", marker_color="#888"))
    fig.add_trace(go.Bar(x=df["Run"], y=df["adapter_loss"], name="With adapter", marker_color="#4cc9f0"))
    fig.update_layout(title="Hard-test loss: base vs adapter (lower is better)", barmode="group", yaxis_title="loss", **LAYOUT)
    return df, fig, ev.get("notes", "")


def scorecard_view(adapters_sel, cats_sel):
    sc = read_json(data_dir() / "chat_scorecard.json", {"adapters": [], "prompts": []})
    adapters = [a for a in (adapters_sel or sc["adapters"]) if a in sc["adapters"]]
    prompts = [p for p in sc["prompts"] if not cats_sel or p["category"] in cats_sel]
    if not prompts or not adapters:
        return pd.DataFrame(), empty_fig("No prompts match"), empty_fig("")
    table = pd.DataFrame([{"Prompt": p["prompt"], "Category": p["category"],
                           **{a: ICON[p["results"].get(a)] for a in adapters}, "Note": p.get("note", "")} for p in prompts])
    z = [[SCORE.get(p["results"].get(a), None) for p in prompts] for a in adapters]
    heat = go.Figure(go.Heatmap(z=z, x=[p["prompt"][:42] for p in prompts], y=adapters, zmin=0, zmax=2, xgap=3, ygap=3,
                                colorscale=[[0, "#e63946"], [0.5, "#ffb703"], [1, "#2ec4b6"]], showscale=False,
                                hovertemplate="%{y}<br>%{x}<extra></extra>"))
    heat.update_layout(title="Chat scorecard (green pass, amber partial, red fail)", **{**LAYOUT, "height": 300})
    totals = {a: sum(SCORE.get(p["results"].get(a), 0) for p in prompts) / (2 * len(prompts)) for a in adapters}
    bar = go.Figure(go.Bar(x=list(totals), y=[v * 100 for v in totals.values()], marker_color=COLORS[: len(totals)],
                           text=[f"{v * 100:.0f}%" for v in totals.values()], textposition="outside"))
    bar.update_layout(title="Score (pass = 1, partial = 0.5)", yaxis=dict(range=[0, 110], title="%"), **{**LAYOUT, "height": 300})
    return table, heat, bar


def dataset_view():
    st = read_json(data_dir() / "dataset_stats.json", {})
    if not st:
        return pd.DataFrame(), empty_fig("No dataset stats. Run dataset_stats.py")
    cats = sorted({c for s in st["categories"].values() for c in s})
    df = pd.DataFrame({split: [st["categories"][split].get(c, 0) for c in cats] for split in st["categories"]}, index=cats)
    fig = go.Figure([go.Bar(name=split, x=cats, y=df[split]) for split in df.columns])
    fig.update_layout(title=f"Examples per category (splits: {st['splits']})", barmode="stack", yaxis_title="examples", **LAYOUT)
    return df.reset_index(names="Category"), fig


def flatten(d, prefix=""):
    out = {}
    for k, v in d.items():
        key = f"{prefix}{k}"
        out.update(flatten(v, key + ".") if isinstance(v, dict) else {key: json.dumps(v) if isinstance(v, list) else v})
    return out


def config_view():
    d = data_dir() / "runs"
    cfgs = {p.parent.name: flatten(read_json(p, {})) for p in sorted(d.glob("*/config.json"))}
    if not cfgs:
        return pd.DataFrame({"Info": ["No configs found"]})
    df = pd.DataFrame(cfgs).fillna("–")
    df.insert(0, "differs", df.apply(lambda r: "●" if r.astype(str).nunique() > 1 else "", axis=1))
    skip = ("data", "adapter_path", "resume_adapter_file", "config", "model")
    return df[~df.index.isin(skip)].reset_index(names="Parameter")


with gr.Blocks(title="roroDJ training dashboard", theme=gr.themes.Soft(primary_hue="indigo")) as demo:
    gr.Markdown("# 🎛️ roroDJ training dashboard\nLive LoRA training monitor with evaluation, chat scorecard, dataset mix and configs.")
    with gr.Row():
        run_sel = gr.Dropdown(multiselect=True, label="Runs to compare", scale=3)
        rescan = gr.Button("↻ Rescan runs", scale=1)
        xaxis = gr.Radio(["iteration", "tokens"], value="iteration", label="X axis", scale=1)
    with gr.Row():
        smooth = gr.Slider(0, 0.95, value=0.6, step=0.05, label="Smoothing")
        every = gr.Slider(2, 60, value=10, step=1, label="Refresh every (s)")
        pause = gr.Checkbox(label="Pause live refresh")
    stamp = gr.Markdown()
    timer = gr.Timer(10)

    with gr.Tabs():
        with gr.Tab("Live training"):
            summary = gr.Dataframe(label="Run summary", interactive=False)
            loss_plot = gr.Plot()
            with gr.Row():
                tp_plot, gap_plot = gr.Plot(), gr.Plot()
        with gr.Tab("Evaluation"):
            ev_notes = gr.Markdown()
            ev_table = gr.Dataframe(interactive=False)
            ev_plot = gr.Plot()
            ev_btn = gr.Button("Reload evaluation")
        with gr.Tab("Chat scorecard"):
            with gr.Row():
                sc_adapters = gr.Dropdown(choices=["v1", "v2", "v3"], value=["v1", "v2", "v3"], multiselect=True, label="Adapters")
                sc_cats = gr.Dropdown(choices=[], multiselect=True, label="Categories (empty = all)")
            sc_bar, sc_heat = gr.Plot(), gr.Plot()
            sc_table = gr.Dataframe(interactive=False, wrap=True)
        with gr.Tab("Dataset"):
            ds_plot = gr.Plot()
            ds_table = gr.Dataframe(interactive=False)
        with gr.Tab("Run configs"):
            gr.Markdown("Rows marked ● differ between runs.")
            cfg_table = gr.Dataframe(interactive=False, wrap=True)

    live_in, live_out = [run_sel, smooth, xaxis], [stamp, summary, loss_plot, tp_plot, gap_plot]
    gr.on(triggers=[timer.tick, run_sel.change, xaxis.change, smooth.release, demo.load], fn=refresh, inputs=live_in, outputs=live_out)
    demo.load(scan_runs, None, run_sel)
    rescan.click(scan_runs, None, run_sel)
    pause.change(lambda p: gr.Timer(active=not p), pause, timer)
    every.change(lambda v: gr.Timer(value=v), every, timer)

    ev_out = [ev_table, ev_plot, ev_notes]
    demo.load(eval_view, None, ev_out)
    ev_btn.click(eval_view, None, ev_out)
    sc_out = [sc_table, sc_heat, sc_bar]
    demo.load(lambda: gr.Dropdown(choices=sorted({p["category"] for p in read_json(data_dir() / "chat_scorecard.json", {"prompts": []})["prompts"]})), None, sc_cats)
    gr.on(triggers=[sc_adapters.change, sc_cats.change, demo.load], fn=scorecard_view, inputs=[sc_adapters, sc_cats], outputs=sc_out)
    demo.load(dataset_view, None, [ds_table, ds_plot])
    demo.load(config_view, None, cfg_table)

if __name__ == "__main__":
    demo.launch()
