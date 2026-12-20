/* Учебный пример для разбора без запуска (режим «Защитник»). Как собрать — README.md рядом. */
#include <stdio.h>
#include <string.h>

/* Пароль лежит не строкой, а байтами, к которым применён XOR: среди строк его не видно. */
static const unsigned char secret[] = { 0x31, 0x35, 0x2E, 0x36, 0x77, 0x68, 0x6A, 0x68, 0x6C };

__declspec(noinline) static int check_password(const char *text)
{
    size_t i;
    if (strlen(text) != sizeof secret) return 0;
    for (i = 0; i < sizeof secret; i++)
        if ((unsigned char)(text[i] ^ 0x5A) != secret[i]) return 0;
    return 1;
}

int main(void)
{
    char line[64];
    printf("Password: ");
    if (!fgets(line, sizeof line, stdin)) return 2;
    line[strcspn(line, "\r\n")] = 0;
    if (check_password(line)) {
        puts("Access granted");
        return 0;
    }
    puts("Wrong password");
    return 1;
}
