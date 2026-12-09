from decimal import Decimal


# arXiv:2310.04378v1, p. 7, Table 2, CLIP SCORE, 768x768, omega=8.
table_rows = (
    (4, "28.60", "27.26"),
    (8, "28.49", "29.84"),
)

print("steps,lcm_clip,dpmpp_clip,lcm_minus_dpmpp")
for steps, lcm, dpmpp in table_rows:
    difference = Decimal(lcm) - Decimal(dpmpp)
    print(f"{steps},{lcm},{dpmpp},{difference:+.2f}")
