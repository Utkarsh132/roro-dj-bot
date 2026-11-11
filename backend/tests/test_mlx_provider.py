from app.config import Settings
from app.services.chat import MLXProvider, get_provider


def test_mlx_provider_selected():
    p = get_provider(Settings(model_provider="mlx"))
    assert isinstance(p, MLXProvider) and p.name == "mlx"


def test_default_not_mlx():
    assert get_provider(Settings(model_provider="fallback")).name == "fallback"
