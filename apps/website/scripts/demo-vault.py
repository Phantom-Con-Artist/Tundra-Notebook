"""A demo vault for the site's pictures. Real public data that ships with scikit-learn, really run.
Usage: python demo-vault.py <vault folder>"""
import os, sys, time, json, uuid
import nbformat as nf
from nbclient import NotebookClient

root = sys.argv[1]
md = lambda s: nf.v4.new_markdown_cell(s)
code = lambda s: nf.v4.new_code_cell(s.strip("\n"))
LOOK = "plt.rcParams.update({'figure.dpi': 130, 'font.size': 9, 'axes.spines.top': False, 'axes.spines.right': False, 'figure.autolayout': True})"

NB = {
"oncology/tumour-screening": (0.02, [
 md("# Tumour screening\n\nWhich threshold finds malignant tumours without sending too many people to biopsy? Wisconsin Diagnostic Breast Cancer data, *569 samples*, 30 measurements each."),
 md("## Data"),
 code(f"""
import numpy as np
import pandas as pd
import matplotlib.pyplot as plt
from sklearn.datasets import load_breast_cancer
from sklearn.model_selection import train_test_split

{LOOK}
raw = load_breast_cancer(as_frame=True)
X, malignant = raw.data, (raw.target == 0).astype(int)
X_train, X_test, y_train, y_test = train_test_split(X, malignant, test_size=0.3, stratify=malignant, random_state=11)
X.iloc[:, :6].describe().loc[['mean', 'std', 'min', 'max']].round(2)"""),
 md("## Model"),
 code("""
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

model = make_pipeline(StandardScaler(), LogisticRegression(C=0.5, max_iter=2000)).fit(X_train, y_train)
risk = model.predict_proba(X_test)[:, 1]
print(f'held-out accuracy {model.score(X_test, y_test):.3f} on {len(y_test)} samples')"""),
 md("## Threshold"),
 code("""
threshold = 0.50
flagged = risk >= threshold"""),
 code("""
from sklearn.metrics import precision_recall_curve

precision, recall, cuts = precision_recall_curve(y_test, risk)
fig, ax = plt.subplots(figsize=(6.2, 2.7))
ax.plot(cuts, recall[:-1], color='#2f6fb0', label='recall')
ax.plot(cuts, precision[:-1], color='#c4762b', label='precision')
ax.axvline(threshold, color='#333', lw=1, ls='--')
ax.set(xlabel='threshold', ylim=(0.6, 1.02)); ax.legend(frameon=False, loc='lower left');"""),
 code("""
missed = int(((y_test == 1) & ~flagged).sum())
needless = int(((y_test == 0) & flagged).sum())
pd.DataFrame({'found': [int(((y_test == 1) & flagged).sum())], 'missed': [missed], 'needless biopsies': [needless]})"""),
]),
"oncology/calibration-check": (1.2, [
 md("# Calibration check\n\nDoes a predicted risk of 30% mean three in ten?"),
 code(f"""
import matplotlib.pyplot as plt
from sklearn.calibration import calibration_curve
from sklearn.datasets import load_breast_cancer
from sklearn.ensemble import RandomForestClassifier
from sklearn.model_selection import cross_val_predict
{LOOK}
X, y = load_breast_cancer(return_X_y=True)
p = cross_val_predict(RandomForestClassifier(300, random_state=0), X, 1 - y, cv=5, method='predict_proba')[:, 1]"""),
 code("""
seen, said = calibration_curve(1 - y, p, n_bins=8)
plt.figure(figsize=(3.4, 3)); plt.plot([0, 1], [0, 1], 'k:', lw=1); plt.plot(said, seen, 'o-', color='#2f6fb0'); plt.xlabel('said'); plt.ylabel('seen');"""),
 code("from sklearn.metrics import brier_score_loss\nround(brier_score_loss(1 - y, p), 4)"),
]),
"vision/digit-embeddings": (4, [
 md("# Digit embeddings\n\nHow far apart do handwritten digits sit in two dimensions? *1,797 images* of 8 by 8 pixels."),
 code(f"""
import matplotlib.pyplot as plt
import numpy as np
from sklearn.datasets import load_digits
from sklearn.decomposition import PCA
from sklearn.manifold import TSNE
{LOOK}
digits = load_digits()
images, labels = digits.data / 16.0, digits.target
reduced = PCA(40, random_state=0).fit_transform(images)"""),
 code("points = TSNE(2, perplexity=32, init='pca', random_state=4).fit_transform(reduced)\npoints.shape"),
 code("""
fig, ax = plt.subplots(figsize=(6.4, 4.2))
s = ax.scatter(*points.T, c=labels, cmap='tab10', s=7, alpha=0.85, linewidths=0)
for d in range(10):
    ax.text(*np.median(points[labels == d], axis=0), str(d), fontsize=13, weight='bold', ha='center', va='center')
ax.set_axis_off();"""),
 code("from sklearn.neighbors import KNeighborsClassifier\nfrom sklearn.model_selection import cross_val_score\nscores = cross_val_score(KNeighborsClassifier(5), points, labels, cv=5)\nprint(f'5-NN in two dimensions: {scores.mean():.3f} ± {scores.std():.3f}')"),
]),
"vision/digit-classifier": (27, [
 md("# Digit classifier\n\nA small network against a linear baseline."),
 code(f"""
import matplotlib.pyplot as plt
from sklearn.datasets import load_digits
from sklearn.model_selection import train_test_split
from sklearn.neural_network import MLPClassifier
{LOOK}
X, y = load_digits(return_X_y=True)
X_train, X_test, y_train, y_test = train_test_split(X / 16.0, y, test_size=0.3, stratify=y, random_state=2)"""),
 code("net = MLPClassifier((96, 48), alpha=1e-3, max_iter=120, random_state=2).fit(X_train, y_train)\nprint(f'{net.n_iter_} epochs, held-out accuracy {net.score(X_test, y_test):.3f}')"),
 code("plt.figure(figsize=(5, 2.2)); plt.plot(net.loss_curve_, color='#2f6fb0'); plt.xlabel('epoch'); plt.ylabel('loss');"),
 code("from sklearn.metrics import ConfusionMatrixDisplay\nConfusionMatrixDisplay.from_estimator(net, X_test, y_test, cmap='Blues', colorbar=False);"),
]),
"chemistry/wine-clusters": (50, [
 md("# Wine clusters\n\nDo 13 chemical measurements recover the three growers?"),
 code(f"""
import matplotlib.pyplot as plt
from sklearn.cluster import KMeans
from sklearn.datasets import load_wine
from sklearn.decomposition import PCA
from sklearn.metrics import adjusted_rand_score
from sklearn.preprocessing import StandardScaler
{LOOK}
wine = load_wine()
Z = StandardScaler().fit_transform(wine.data)"""),
 code("found = KMeans(3, n_init=20, random_state=0).fit_predict(Z)\nround(adjusted_rand_score(wine.target, found), 3)"),
 code("p = PCA(2).fit_transform(Z)\nplt.figure(figsize=(4.6, 3)); plt.scatter(*p.T, c=found, cmap='viridis', s=14);"),
]),
"metabolic/progression-ridge": (75, [
 md("# Diabetes progression, ridge path"),
 code(f"""
import numpy as np, matplotlib.pyplot as plt
from sklearn.datasets import load_diabetes
from sklearn.linear_model import Ridge, RidgeCV
{LOOK}
d = load_diabetes(as_frame=True)
alphas = np.logspace(-3, 2, 60)
best = RidgeCV(alphas, cv=10).fit(d.data, d.target)
print('alpha', round(best.alpha_, 3), ' R²', round(best.score(d.data, d.target), 3))"""),
 code("path = np.array([Ridge(a).fit(d.data, d.target).coef_ for a in alphas])\nplt.figure(figsize=(5, 2.6)); plt.semilogx(alphas, path, lw=1.2); plt.axvline(best.alpha_, color='k', ls=':');"),
]),
"metabolic/feature-audit": (170, [
 md("# Feature audit\n\nUnits and missing values, before any model."),
 code("from sklearn.datasets import load_diabetes\nframe = load_diabetes(as_frame=True, scaled=False).frame\nframe.isna().sum().sum(), frame.shape"),
 code("frame.groupby('sex')['target'].agg(['mean', 'std', 'count']).round(1)"),
 code("assert frame['bp'].between(60, 130).all(), 'blood pressure out of range'"),
]),
"scratch": (400, [md("# Scratch"), code("import sklearn\nsklearn.__version__")]),
}
for name, (hours, cells) in NB.items():
    nb = nf.v4.new_notebook(cells=cells)
    for c in nb.cells:
        c.id = uuid.uuid4().hex[:8]
    if name != "oncology/tumour-screening":
        NotebookClient(nb, timeout=180, allow_errors=True, kernel_name="python3").execute()
    nb.metadata = {"language_info": {"name": "python", "version": sys.version.split()[0]}}
    path = os.path.join(root, name + ".ipynb")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    nf.write(nb, path)
    t = time.time() - hours * 3600
    os.utime(path, (t, t))
    bad = [c.outputs[-1].ename + ": " + c.outputs[-1].evalue for c in nb.cells if c.cell_type == "code" and c.get("outputs") and c.outputs[-1].output_type == "error"]
    print(name, "ok" if not bad else bad)
