IDENTIFICATION DIVISION.
PROGRAM-ID. TRIAL.
*> Trial balance. Reads a postings file (accountId,amount[,flag] per line)
*> given as first argument and prints, sorted by account:
*>   accountId,debits,credits,balance
*> where debits is the sum of the positive postings, credits the sum of the
*> negative ones (as a positive number) and balance = debits - credits; then
*> one last line:
*>   TOTAL,debits,credits,balance
*> In a sound double-entry ledger the total debits equal the total credits and
*> the total balance is zero. Deterministic fixed-point arithmetic; a table or
*> total overflow stops the program with a non-zero exit code.
ENVIRONMENT DIVISION.
INPUT-OUTPUT SECTION.
FILE-CONTROL.
    SELECT POSTINGS-FILE ASSIGN TO WS-FILE-NAME
        ORGANIZATION IS LINE SEQUENTIAL.
DATA DIVISION.
FILE SECTION.
FD  POSTINGS-FILE.
01  POSTING-REC                 PIC X(512).
WORKING-STORAGE SECTION.
01  WS-FILE-NAME                PIC X(512).
01  WS-EOF                      PIC X VALUE "N".
01  WS-ACCT                     PIC X(64).
01  WS-AMT-STR                  PIC X(64).
01  WS-AMT                      PIC S9(12)V9(4).
01  WS-COUNT                    PIC 9(4) COMP-5 VALUE 0.
01  WS-I                        PIC 9(4) COMP-5.
01  WS-TOTAL-DEBITS             PIC S9(15)V9(4) VALUE 0.
01  WS-TOTAL-CREDITS            PIC S9(15)V9(4) VALUE 0.
01  WS-BALANCE                  PIC S9(15)V9(4).
01  WS-OUT-D                    PIC -(15)9.9999.
01  WS-OUT-C                    PIC -(15)9.9999.
01  WS-OUT-B                    PIC -(15)9.9999.
01  ACCT-TABLE.
    02  ACCT-ENTRY OCCURS 0 TO 1000 TIMES DEPENDING ON WS-COUNT
                   ASCENDING KEY IS T-ACCT-ID.
        03  T-ACCT-ID           PIC X(64).
        03  T-DEBITS            PIC S9(15)V9(4).
        03  T-CREDITS           PIC S9(15)V9(4).
PROCEDURE DIVISION.
    ACCEPT WS-FILE-NAME FROM ARGUMENT-VALUE
    OPEN INPUT POSTINGS-FILE
    PERFORM UNTIL WS-EOF = "Y"
        READ POSTINGS-FILE
            AT END MOVE "Y" TO WS-EOF
            NOT AT END PERFORM ADD-POSTING
        END-READ
    END-PERFORM
    CLOSE POSTINGS-FILE
    IF WS-COUNT > 1
        SORT ACCT-ENTRY ASCENDING KEY T-ACCT-ID
    END-IF
    PERFORM VARYING WS-I FROM 1 BY 1 UNTIL WS-I > WS-COUNT
        COMPUTE WS-BALANCE = T-DEBITS(WS-I) - T-CREDITS(WS-I)
        MOVE T-DEBITS(WS-I) TO WS-OUT-D
        MOVE T-CREDITS(WS-I) TO WS-OUT-C
        MOVE WS-BALANCE TO WS-OUT-B
        DISPLAY FUNCTION TRIM(T-ACCT-ID(WS-I)) "," FUNCTION TRIM(WS-OUT-D) ","
                FUNCTION TRIM(WS-OUT-C) "," FUNCTION TRIM(WS-OUT-B)
    END-PERFORM
    COMPUTE WS-BALANCE = WS-TOTAL-DEBITS - WS-TOTAL-CREDITS
    MOVE WS-TOTAL-DEBITS TO WS-OUT-D
    MOVE WS-TOTAL-CREDITS TO WS-OUT-C
    MOVE WS-BALANCE TO WS-OUT-B
    DISPLAY "TOTAL," FUNCTION TRIM(WS-OUT-D) "," FUNCTION TRIM(WS-OUT-C) ","
            FUNCTION TRIM(WS-OUT-B)
    STOP RUN.

ADD-POSTING.
    MOVE SPACES TO WS-ACCT WS-AMT-STR
    UNSTRING POSTING-REC DELIMITED BY "," INTO WS-ACCT WS-AMT-STR
    IF WS-ACCT = SPACES
        EXIT PARAGRAPH
    END-IF
    MOVE FUNCTION NUMVAL(WS-AMT-STR) TO WS-AMT
    MOVE 0 TO WS-I
    PERFORM UNTIL WS-I >= WS-COUNT
               OR FUNCTION TRIM(WS-ACCT) = FUNCTION TRIM(T-ACCT-ID(WS-I + 1))
        ADD 1 TO WS-I
    END-PERFORM
    IF WS-I >= WS-COUNT
        IF WS-COUNT >= 1000
            DISPLAY "too many accounts (max 1000)" UPON SYSERR
            MOVE 2 TO RETURN-CODE
            STOP RUN
        END-IF
        ADD 1 TO WS-COUNT
        MOVE WS-ACCT TO T-ACCT-ID(WS-COUNT)
        MOVE 0 TO T-DEBITS(WS-COUNT) T-CREDITS(WS-COUNT)
    END-IF
    ADD 1 TO WS-I
    IF WS-AMT > 0
        ADD WS-AMT TO T-DEBITS(WS-I) WS-TOTAL-DEBITS ON SIZE ERROR
            DISPLAY "debit total overflow" UPON SYSERR
            MOVE 3 TO RETURN-CODE
            STOP RUN
        END-ADD
    ELSE
        SUBTRACT WS-AMT FROM T-CREDITS(WS-I) WS-TOTAL-CREDITS ON SIZE ERROR
            DISPLAY "credit total overflow" UPON SYSERR
            MOVE 3 TO RETURN-CODE
            STOP RUN
        END-SUBTRACT
    END-IF.
