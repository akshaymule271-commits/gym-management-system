from decimal import Decimal, InvalidOperation, ROUND_HALF_UP


def format_inr(value):
    """Format a monetary value using Indian digit grouping and two decimals."""
    try:
        amount = Decimal(str(value if value is not None else 0)).quantize(
            Decimal('0.01'), rounding=ROUND_HALF_UP
        )
    except (InvalidOperation, ValueError, TypeError):
        amount = Decimal('0.00')

    sign = '-' if amount < 0 else ''
    whole, fraction = f'{abs(amount):.2f}'.split('.')
    if len(whole) > 3:
        tail = whole[-3:]
        head = whole[:-3]
        pairs = []
        while head:
            pairs.insert(0, head[-2:])
            head = head[:-2]
        whole = ','.join([*pairs, tail])
    return f'{sign}₹{whole}.{fraction}'
